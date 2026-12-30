import { closeSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { homedir, machine } from "node:os";
import {
  localizedHeadline,
  localizedSuggestion,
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
import { modelConnectionFinding, type DoctorLocalContext } from "./local-context.ts";
import { loginRecoveryCommand } from "./recovery.ts";
import { scanPathHits } from "./path-scan-child.ts";
export { scanPathHits } from "./path-scan-child.ts";
export type { PathScanResult } from "./path-scan.ts";
import {
  aggregateStatus,
  agentRepairSummary,
  agentRepairSummaryRisk,
  buildAgentMcpCheck,
  attentionHosts,
  hostSubcheck,
  scanHost,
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

interface SemVer {
  core: [number, number, number];
  prerelease: (string | number)[];
}

function parseSemver(version: string): SemVer | undefined {
  const match = version
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return undefined;
  const prerelease = match[4]?.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: prerelease ?? [],
  };
}

/** Return true when `current` satisfies `>= required` for a complete x.y.z version. */
export function satisfiesMinVersion(current: string, required: string): boolean {
  const left = parseSemver(current);
  const right = parseSemver(required);
  return Boolean(left && right && compareSemver(current, required) >= 0);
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

/** SemVer precedence, including numeric prerelease identifiers and build metadata. */
export function compareSemver(left: string, right: string): number {
  const leftVersion = parseSemver(left);
  const rightVersion = parseSemver(right);
  if (!leftVersion || !rightVersion) return 0;
  for (let index = 0; index < 3; index++) {
    const lower = leftVersion.core[index]!;
    const upper = rightVersion.core[index]!;
    if (lower > upper) return 1;
    if (lower < upper) return -1;
  }
  if (leftVersion.prerelease.length === 0 || rightVersion.prerelease.length === 0) {
    if (leftVersion.prerelease.length === rightVersion.prerelease.length) return 0;
    return leftVersion.prerelease.length === 0 ? 1 : -1;
  }
  const length = Math.max(leftVersion.prerelease.length, rightVersion.prerelease.length);
  for (let index = 0; index < length; index++) {
    const lower = leftVersion.prerelease[index];
    const upper = rightVersion.prerelease[index];
    if (lower === undefined) return -1;
    if (upper === undefined) return 1;
    if (lower === upper) continue;
    if (typeof lower === "number" && typeof upper === "number") return lower > upper ? 1 : -1;
    if (typeof lower === "number") return -1;
    if (typeof upper === "number") return 1;
    return lower > upper ? 1 : -1;
  }
  return 0;
}

const PATH_SCOPE: LocalizedText = {
  "en-US": "Running executable, install method, and PATH duplicates",
  "zh-CN": "当前执行程序、安装方式与 PATH 多份安装",
};

/**
 * Mach-O / ELF / PE machine ids mapped onto Node `process.arch` names.
 *
 * Only a name Node can actually report may appear here, because the whole check
 * is `arches.includes(process.arch)`. A 32-bit id must not borrow the 64-bit
 * name: `CPU_TYPE_X86` (0x7) is 32-bit i386 and `CPU_TYPE_ARM` (0xc) is 32-bit
 * ARM, so mapping them to `x64` / `arm64` made a 32-bit payload on a 64-bit host
 * read as a match — a silent green light on the wrong binary. The 64-bit Mach-O
 * ids carry the `0x0100_0000` ABI flag, which is why 0x01000007 and 0x0100000c
 * are the x64 / arm64 ones. Ids keep their own honest names (`ia32`, `arm`) so a
 * genuinely 32-bit runtime still matches, and an unlisted id yields no verdict
 * below rather than an invented architecture string that could only mismatch.
 */
const MACH_O_CPUS: Record<number, string> = {
  0x00000007: "ia32", // CPU_TYPE_X86, 32-bit
  0x01000007: "x64", // CPU_TYPE_X86 with the 64-bit ABI flag
  0x0000000c: "arm", // CPU_TYPE_ARM, 32-bit
  0x0100000c: "arm64", // CPU_TYPE_ARM with the 64-bit ABI flag
  0x0100000e: "arm64", // arm64e, close enough for a channel match
};
const ELF_MACHINES: Record<number, string> = {
  0x03: "ia32", // EM_386
  0x28: "arm", // EM_ARM, 32-bit
  0x3e: "x64", // EM_X86_64
  0xb7: "arm64", // EM_AARCH64
};
const PE_MACHINES: Record<number, string> = {
  0x014c: "ia32", // IMAGE_FILE_MACHINE_I386
  0x01c0: "arm", // IMAGE_FILE_MACHINE_ARM
  0x8664: "x64",
  0xaa64: "arm64",
};

/**
 * An architecture we can name, or none at all.
 *
 * Inventing a label (`unknown-mach-o-18`) was worse than saying nothing: it can
 * never equal `process.arch`, so an unfamiliar but perfectly readable header was
 * judged a definite mismatch and failed the check. Not knowing is `undefined`,
 * which the caller reports as no verdict.
 */
function namedArch(name: string | undefined): string[] | undefined {
  return name ? [name] : undefined;
}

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
      return namedArch(MACH_O_CPUS[cpu]);
    }
    if (magic === 0xcffaedfe || magic === 0xcefaedfe) {
      const cpu = head.readUInt32BE(4);
      return namedArch(MACH_O_CPUS[cpu]);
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
        const name = MACH_O_CPUS[cpu];
        if (name) arches.push(name);
      }
      return arches.length > 0 ? arches : undefined;
    }
    if (head[0] === 0x7f && head.toString("latin1", 1, 4) === "ELF") {
      const machine = head.readUInt16LE(18);
      return namedArch(ELF_MACHINES[machine]);
    }
    if (head.toString("latin1", 0, 2) === "MZ" && read >= 64) {
      const peOffset = head.readUInt32LE(0x3c);
      if (peOffset > 0 && peOffset < 4096) {
        const pe = Buffer.alloc(6);
        const peRead = readSync(handle, pe, 0, 6, peOffset);
        if (peRead === 6 && pe.toString("latin1", 0, 4) === "PE\0\0") {
          const machine = pe.readUInt16LE(4);
          return namedArch(PE_MACHINES[machine]);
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
const NODE_ARCH_BY_MACHINE: Readonly<Record<string, string>> = {
  x86_64: "x64",
  amd64: "x64",
  x64: "x64",
  i386: "ia32",
  i486: "ia32",
  i586: "ia32",
  i686: "ia32",
  x86: "ia32",
  aarch64: "arm64",
  arm64: "arm64",
};

export function binaryArchVerdict(
  arches: readonly string[] | undefined,
  machineName: string,
): "matched" | "mismatch" | "unreadable" {
  const hostArch = NODE_ARCH_BY_MACHINE[machineName.toLowerCase()];
  if (arches === undefined || hostArch === undefined) return "unreadable";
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
  machineName = machine(),
): DoctorSubcheck & { detailI18n: { "en-US": string; "zh-CN": string } } {
  if (installMethod !== "binary") {
    const detailI18n = {
      "en-US": `channel ${installMethod} ships no platform executable to match`,
      "zh-CN": `${installMethod} 渠道不含平台可执行文件，无架构可匹配`,
    };
    return {
      name: "binary_arch_match",
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotApplicable,
      detail: localize(detailI18n),
      detailI18n,
    };
  }
  const arches = executableArchitectures(process.execPath);
  const verdict = binaryArchVerdict(arches, machineName);
  if (arches === undefined || verdict === "unreadable") {
    const hostKnown = NODE_ARCH_BY_MACHINE[machineName.toLowerCase()] !== undefined;
    // A readable header with an unfamiliar id is not evidence of health.
    const detailI18n = hostKnown
      ? {
          "en-US": `no architecture could be read from the executable header at ${shortenPath(process.execPath)}`,
          "zh-CN": `未能从 ${shortenPath(process.execPath)} 的可执行文件头读出架构标识`,
        }
      : {
          "en-US": `host architecture ${machineName} is not recognized; executable compatibility was not verified`,
          "zh-CN": `无法识别本机架构 ${machineName}，未核验可执行文件兼容性`,
        };
    return {
      name: "binary_arch_match",
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      detail: localize(detailI18n),
      detailI18n,
    };
  }
  const detailI18n = {
    "en-US": `executable carries ${arches.join(", ")}; host is ${machineName}`,
    "zh-CN": `可执行文件含 ${arches.join(", ")}，本机为 ${machineName}`,
  };
  return {
    name: "binary_arch_match",
    status: verdict === "matched" ? DoctorStatus.Pass : DoctorStatus.Fail,
    reason: null,
    detail: localize(detailI18n),
    detailI18n,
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
  const headlineText = {
    "en-US": `${shortEntry} · ${context.installMethod}`,
    "zh-CN": `${shortEntry} · ${context.installMethod}`,
  };
  const headline = localize(headlineText);
  const base = {
    id: "path",
    section: DoctorSection.Install,
    scope: localize(PATH_SCOPE),
    headline,
    headlineI18n: headlineText,
  };
  const scan = await scanPathHits(
    [identity.binName, "bailian"],
    250,
    2000,
    undefined,
    entry,
    identity.npmPackage,
  );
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
  if (uniqueHits.length === 0 && !scan.versionsComplete) {
    return {
      ...base,
      status: DoctorStatus.Warn,
      reason: null,
      headline,
      evidence: [
        ...(blind ?? []),
        localize({
          "en-US": "The PATH scan did not return a complete result.",
          "zh-CN": "PATH 扫描未返回完整结果，无法确认安装情况。",
        }),
      ],
      ...localizedSuggestion(localize, {
        "en-US": "Check slow PATH entries and retry.",
        "zh-CN": "请检查响应缓慢的 PATH 目录后重试。",
      }),
      suggestionRisk: "read",
    };
  }

  if (uniqueHits.length > 0 && scan.runningTarget === undefined) {
    return {
      ...base,
      status: DoctorStatus.Warn,
      reason: null,
      headline,
      evidence: [
        ...uniqueHits.map((hit) => shortenPath(hit)),
        ...(blind ?? []),
        localize({
          "en-US":
            "The running executable could not be resolved; duplicate installs cannot be confirmed.",
          "zh-CN": "未能解析当前运行文件，无法确认是否存在重复安装。",
        }),
      ],
      ...localizedSuggestion(localize, {
        "en-US": "Check PATH access and the running executable, then retry.",
        "zh-CN": "请检查 PATH 访问和当前运行文件后重试。",
      }),
      suggestionRisk: "read",
    };
  }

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
      ...localizedSuggestion(localize, {
        "en-US":
          "The PATH sweep was incomplete (unreadable directories, or the time budget ran out between entries), so an install sitting in one of them is invisible. Fix access, or shorten PATH, then re-run.",
        "zh-CN":
          "PATH 扫描不完整（目录无权限，或条目间的预算耗尽），其中一个目录里的安装就看不见。请修复访问或精简 PATH，再重跑。",
      }),
      suggestionRisk: "read",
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
      ...localizedSuggestion(localize, {
        "en-US":
          "This looks like a source or ad-hoc run; install the package so PATH and updates resolve.",
        "zh-CN": "这像是在源码或临时方式下运行；请安装发布包，PATH 与升级才会命中。",
      }),
      suggestionRisk: "write-user-exec",
    };
  }

  // A hit whose target could not be resolved is neither this run nor a confirmed
  // duplicate. Counting it either way would state a fact the scan does not have.
  const unresolvedHits = uniqueHits.filter((hit) => scan.targets[hit] === undefined);
  const resolvedHits = uniqueHits.filter((hit) => scan.targets[hit] !== undefined);
  const runningReal = scan.runningTarget ?? entry;
  const otherHits = resolvedHits.filter((hit) => scan.targets[hit] !== runningReal);
  const runningIsOnPath = resolvedHits.length > otherHits.length;
  // With unreadable entries or unknown targets the sweep cannot say where the
  // shell would land, so "this run is not on PATH" stays unproven.
  const sweepBlind =
    unresolvedHits.length > 0 || scan.skipped.length > 0 || scan.unexamined.length > 0;
  const otherVersions = otherHits.map((hit) => ({ path: hit, version: scan.versions[hit] }));
  const unknownTargetNote =
    unresolvedHits.length > 0
      ? [
          localize({
            "en-US": `${unresolvedHits.length} PATH hit(s) could not be resolved to a target and are not counted as duplicates: ${unresolvedHits.map((hit) => shortenPath(hit)).join(", ")}`,
            "zh-CN": `${unresolvedHits.length} 个 PATH 命中无法解析真实目标，未计入重复副本：${unresolvedHits.map((hit) => shortenPath(hit)).join(", ")}`,
          }),
        ]
      : [];
  const versionGaps = [
    ...unknownTargetNote,
    ...(blind ?? []),
    ...(!scan.versionsComplete
      ? [
          localize({
            "en-US": "The time budget expired before PATH package versions were fully checked",
            "zh-CN": "超时预算耗尽，PATH 副本的包版本未能完整检查",
          }),
        ]
      : []),
  ];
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
        ...versionGaps,
      ],
      ...localizedSuggestion(localize, {
        "en-US": `The running copy is older than another PATH hit. Remove the stale copy or fix PATH order, then re-run ${formatCommand(identity, "doctor")} to confirm.`,
        "zh-CN": `本次执行的副本旧于 PATH 上的另一份。请删除旧副本或调整 PATH 顺序，再重跑 ${formatCommand(identity, "doctor")} 确认。`,
      }),
      suggestionRisk: "write-user-exec",
    };
  }

  if (otherHits.length > 0) {
    const detail = otherHits
      .map((hit) => {
        const found = otherVersions.find((candidate) => candidate.path === hit)?.version;
        return found ? `${shortenPath(hit)} ${found}` : shortenPath(hit);
      })
      .join(", ");
    // When the running copy is one of the PATH hits this is a plain
    // multi-install situation. When it is not *and* the sweep was complete, the
    // shell and this report are looking at two different copies — exactly the
    // "I fixed it and nothing changed" trap, so it has to be said out loud. An
    // incomplete sweep cannot support that claim, so the wording stays bounded.
    const canLocateRun = runningIsOnPath || !sweepBlind;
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
              // Confirmed targets only. The evidence line above states that
              // unresolved hits are not counted, so a headline using the raw hit
              // count argued with its own report.
              "en-US": `${resolvedHits.length} installs on PATH: ${detail}`,
              "zh-CN": `PATH 上有 ${resolvedHits.length} 份安装：${detail}`,
            })
          : canLocateRun
            ? localize({
                "en-US": `this run is not on PATH (source or ad-hoc); PATH resolves to: ${detail}`,
                "zh-CN": `本次执行的副本不在 PATH 上（源码或临时运行）；PATH 实际命中的是：${detail}`,
              })
            : localize({
                "en-US": `PATH resolves to: ${detail}; the sweep was incomplete, so this run may still sit in an entry that was not checked`,
                "zh-CN": `PATH 实际命中：${detail}；本次扫描不完整，当前副本仍可能位于未检查的 PATH 条目`,
              }),
        ...versionGaps,
      ],
      ...localizedSuggestion(
        localize,
        runningIsOnPath
          ? {
              "en-US": `Multiple \`${identity.binName}\` binaries are on PATH; ensure the intended one wins (PATH order or remove the stale copy), then re-run doctor.`,
              "zh-CN": `PATH 上存在多份 \`${identity.binName}\`，请确认命中的是预期副本（调整 PATH 顺序或删除旧副本），再重跑 doctor。`,
            }
          : canLocateRun
            ? {
                "en-US": `The copy you are reading is not the copy a shell would run. Compare ${shortEntry} with ${detail}.`,
                "zh-CN": `这份报告和终端实际会跑的不是同一份 bl：${shortEntry} 对比 ${detail}。`,
              }
            : {
                "en-US": `Make the PATH sweep complete first (fix unreadable entries, shorten PATH), then re-run doctor to compare ${shortEntry} with ${detail}.`,
                "zh-CN": `请先让 PATH 扫描完整（修复无权限条目、精简 PATH），再重跑 doctor 对比 ${shortEntry} 与 ${detail}。`,
              },
      ),
      suggestionRisk: runningIsOnPath ? "write-user-exec" : "read",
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
      ...versionGaps,
    ],
    ...(blind
      ? {
          status: DoctorStatus.Warn,
          ...localizedSuggestion(localize, {
            "en-US":
              "A PATH entry could not be read, so a duplicate install sitting there would be invisible. Check the unreadable directory.",
            "zh-CN": "有 PATH 目录读不到，其中的重复安装会被漏掉。请检查无权限访问的那个目录。",
          }),
          suggestionRisk: "read" as const,
        }
      : unresolvedHits.length > 0
        ? {
            status: DoctorStatus.Warn,
            ...localizedSuggestion(localize, {
              "en-US":
                "A PATH hit could not be resolved to its real target, so a duplicate behind it cannot be ruled out. Check that entry's permissions, then re-run doctor.",
              "zh-CN":
                "有 PATH 命中无法解析真实目标，其背后的重复副本无法排除。请检查该条目的访问权限后重跑 doctor。",
            }),
            suggestionRisk: "read" as const,
          }
        : !scan.versionsComplete
          ? {
              status: DoctorStatus.Warn,
              ...localizedSuggestion(localize, {
                "en-US":
                  "The time budget expired before PATH package versions were fully checked, so a newer duplicate cannot be ruled out. Shorten PATH and re-run doctor.",
                "zh-CN":
                  "超时预算耗尽，PATH 副本的包版本未能完整检查，因此无法排除更新副本。请精简 PATH 后重跑 doctor。",
              }),
              suggestionRisk: "write-user-exec" as const,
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
    headlineI18n: {
      "en-US": `${identity.version} (${context.installMethod})`,
      "zh-CN": `${identity.version} (${context.installMethod})`,
    },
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
  const { detailI18n: binaryArchDetailI18n, ...binaryArchSubcheck } = buildBinaryArchSubcheck(
    context.installMethod,
    localize,
  );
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
      headlineI18n: {
        "en-US": `${platform} · Node ${process.versions.node} (< ${MIN_NODE_VERSION})`,
        "zh-CN": `${platform} · Node ${process.versions.node} (< ${MIN_NODE_VERSION})`,
      },
      // Headline already carries os/node; keep one actionable fact for text/JSON.
      evidence: [
        localize({
          "en-US": `Node ${process.versions.node} is below the required ${MIN_NODE_VERSION}`,
          "zh-CN": `Node ${process.versions.node} 低于要求 ${MIN_NODE_VERSION}`,
        }),
      ],
      ...localizedSuggestion(localize, {
        "en-US": `Upgrade Node to >=${MIN_NODE_VERSION}.`,
        "zh-CN": `请将 Node 升级到 >=${MIN_NODE_VERSION}。`,
      }),
      suggestionRisk: "write-user-exec",
      subchecks: [binaryArchSubcheck],
    };
  }
  const verdict = compatVerdict(binaryArchSubcheck);
  const headlineText =
    verdict.status === DoctorStatus.Fail
      ? {
          "en-US": `${platform} · ${binaryArchDetailI18n["en-US"]}`,
          "zh-CN": `${platform} · ${binaryArchDetailI18n["zh-CN"]}`,
        }
      : {
          "en-US": `${platform} · Node ${process.versions.node}`,
          "zh-CN": `${platform} · Node ${process.versions.node}`,
        };
  const headline = localize(headlineText);
  return {
    id: "compat",
    section: DoctorSection.Install,
    scope,
    status: verdict.status,
    reason: verdict.reason,
    headline,
    headlineI18n: headlineText,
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
          ...localizedSuggestion(localize, {
            "en-US":
              "Reinstall the package built for this platform and architecture, then re-run doctor.",
            "zh-CN": "请按当前平台与架构重装对应的包，再重跑 doctor。",
          }),
          suggestionRisk: "write-user-exec",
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
  const headlineText = {
    "en-US": `profile ${context.profileName} · key=${keySource} url=${baseUrlSource} · ${shortConfigPath}`,
    "zh-CN": `Profile ${context.profileName} · Key=${keySource} URL=${baseUrlSource} · ${shortConfigPath}`,
  };
  const headline = localize(headlineText);
  if (context.configFileState === "unreadable") {
    return {
      id: "config",
      section: DoctorSection.Environment,
      scope,
      status: DoctorStatus.Warn,
      reason: null,
      ...localizedHeadline(localize, {
        "en-US": `profile ${context.profileName} · config file unreadable · ${shortConfigPath}`,
        "zh-CN": `Profile ${context.profileName} · 配置文件不可读 · ${shortConfigPath}`,
      }),
      evidence: [
        localize({
          "en-US":
            "The config file could not be read; runtime values may have fallen back to defaults",
          "zh-CN": "配置文件无法读取；运行时配置可能已回退到默认值",
        }),
      ],
      ...localizedSuggestion(localize, {
        "en-US": `Check read permissions for ${shortConfigPath}, then re-run doctor.`,
        "zh-CN": `请检查 ${shortConfigPath} 的读取权限，再重跑 doctor。`,
      }),
      suggestionRisk: "read",
    };
  }
  if (context.configFileState === "corrupted") {
    return {
      id: "config",
      section: DoctorSection.Environment,
      scope,
      status: DoctorStatus.Fail,
      reason: null,
      ...localizedHeadline(localize, {
        "en-US": `profile ${context.profileName} · config file corrupted · ${shortConfigPath}`,
        "zh-CN": `Profile ${context.profileName} · 配置文件已损坏 · ${shortConfigPath}`,
      }),
      evidence: [
        localize({
          "en-US":
            "Config is not valid JSON or its root is not an object; runtime fell back to defaults",
          "zh-CN": "配置不是有效的 JSON，或根节点不是对象；运行时已回退到默认配置",
        }),
      ],
      ...localizedSuggestion(localize, {
        "en-US": `Fix or recreate ${shortConfigPath}, then re-run doctor.`,
        "zh-CN": `请修复或重建 ${shortConfigPath}，再重跑 doctor。`,
      }),
      suggestionRisk: "write-user-exec",
    };
  }
  if (context.configFileState === "environment_mismatch") {
    return {
      id: "config",
      section: DoctorSection.Environment,
      scope,
      status: DoctorStatus.Fail,
      reason: null,
      ...localizedHeadline(localize, {
        "en-US": `profile ${context.profileName} · config environment mismatch · ${shortConfigPath}`,
        "zh-CN": `Profile ${context.profileName} · 配置控制面环境不匹配 · ${shortConfigPath}`,
      }),
      evidence: [
        localize({
          "en-US":
            "Config file belongs to a different control-plane environment; runtime ignored it and used defaults",
          "zh-CN": "配置文件属于另一控制面环境；运行时已忽略该文件并使用默认配置",
        }),
      ],
      ...localizedSuggestion(localize, {
        "en-US": `Fix or recreate ${shortConfigPath} so it matches the selected control-plane environment, then re-run doctor.`,
        "zh-CN": `请修复或重建 ${shortConfigPath}，使其与当前控制面环境一致，再重跑 doctor。`,
      }),
      suggestionRisk: "write-user-exec",
    };
  }
  if (context.auth.modelConnectionIssue) {
    return {
      id: "config",
      section: DoctorSection.Environment,
      scope,
      evidence: [headline],
      ...modelConnectionFinding(context.auth.modelConnectionIssue, localize),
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
      headlineI18n: headlineText,
      evidence: [
        localize({
          "en-US": `api-key from ${keySource}; base-url from ${baseUrlSource}`,
          "zh-CN": `api-key 来自 ${keySource}；base-url 来自 ${baseUrlSource}`,
        }),
      ],
      ...localizedSuggestion(localize, {
        "en-US":
          "API key and base URL resolve from different sources and may not match; verify with config show.",
        "zh-CN": "API Key 与 Base URL 来源不同、可能不匹配；请用 config show 核对预期来源。",
      }),
      suggestionRisk: "read",
    };
  }
  return {
    id: "config",
    section: DoctorSection.Environment,
    scope,
    status: DoctorStatus.Pass,
    reason: null,
    headline,
    headlineI18n: headlineText,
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
  // Local presence is independent of endpoint validity, diagnosed under config.
  const keySource = context.auth.modelConnectionIssue
    ? context.provenance.apiKeySource
    : apiKey?.source;
  if (keySource) {
    configured.push("api-key");
    parts.push(`api-key(${keySource})`);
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
    const emptyText = { "en-US": "no credentials configured", "zh-CN": "未配置任何凭证" };
    const empty = localize(emptyText);
    // OAuth is the documented first-run mode, and the mode must be named: bare
    // `auth login` rejects itself. Pinning the Profile keeps the advice on the account
    // this report describes instead of whichever one is active when it is pasted.
    const loginCommand = loginRecoveryCommand(
      identity,
      {
        configName: context.profileName,
        recoveryConfigName: context.recoveryConfigName,
        consoleSite: context.consoleSite,
      },
      "--oauth",
    );
    return {
      id: "identity",
      section: DoctorSection.Credentials,
      scope,
      status: DoctorStatus.Warn,
      reason: null,
      headline: empty,
      headlineI18n: emptyText,
      evidence: [empty],
      ...localizedSuggestion(localize, {
        "en-US": `Configure credentials with ${loginCommand} to enable platform-side checks.`,
        "zh-CN": `运行 ${loginCommand} 配置凭证，才能进行平台侧检查。`,
      }),
      suggestionRisk: "write-user-exec",
      subchecks: [serverVerify],
    };
  }
  const headlineText = {
    "en-US": `local · ${parts.join(" · ")}`,
    "zh-CN": `本地 · ${parts.join(" · ")}`,
  };
  const headline = localize(headlineText);
  return {
    id: "identity",
    section: DoctorSection.Credentials,
    scope,
    status: DoctorStatus.Pass,
    reason: null,
    headline,
    headlineI18n: headlineText,
    evidence: [headline],
    structured: { configured },
    ...localizedSuggestion(localize, {
      "en-US": `To confirm the credentials actually work, run ${formatCommand(identity, "doctor auth")}.`,
      "zh-CN": `要确认凭证可用，请运行 ${formatCommand(identity, "doctor auth")}。`,
    }),
    suggestionRisk: "read",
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

  const entryCount = scans.reduce((total, scan) => total + scan.entries.length, 0);
  const linkCount = scans.reduce(
    (total, scan) =>
      total +
      scan.entries.filter((entry) =>
        ["installed", "foreign_link", "broken_link"].includes(entry.state),
      ).length,
    0,
  );
  const scope = localize({
    "en-US": "Per-host skill links and host config readability",
    "zh-CN": "逐宿主技能软链与宿主目录可读性",
  });
  const status = aggregateStatus(scans);

  // Bare doctor only names a few problem hosts; full per-host detail is doctor agent.
  // Same rule as `doctor agent` and as the per-host subchecks: a directory that merely
  // exists is not a host needing attention, so this count and the top-level status can
  // never describe the same machine differently.
  const attention = attentionHosts(scans);
  const sampleIds = attention
    .slice(0, MAX_AGENT_SAMPLE_IDS)
    .map((scan) => scan.target.id)
    .join(", ");
  const inventoryText = {
    "en-US": `${canonical.length} skill(s) · ${scans.length} host(s) · ${entryCount} entry/entries (${linkCount} known link(s))`,
    "zh-CN": `${canonical.length} 个技能 · ${scans.length} 个宿主 · ${entryCount} 个条目（已知软链 ${linkCount} 个）`,
  };
  const headlineText =
    attention.length > 0
      ? {
          "en-US": `${inventoryText["en-US"]} · ${attention.length} host(s) need attention`,
          "zh-CN": `${inventoryText["zh-CN"]} · ${attention.length} 个宿主需处理`,
        }
      : status !== DoctorStatus.Pass
        ? scans.some((scan) => scan.dirState === "unreadable")
          ? {
              "en-US": `${inventoryText["en-US"]} · no readable bailian skill installation found`,
              "zh-CN": `${inventoryText["zh-CN"]} · 未找到可读取的 bailian 技能安装`,
            }
          : {
              "en-US": `${inventoryText["en-US"]} · no bailian skill installed anywhere`,
              "zh-CN": `${inventoryText["zh-CN"]} · 均未安装 bailian 技能`,
            }
        : {
            "en-US": `${canonical.length} skill(s) installed · ${scans.length} host(s), ${entryCount} entry/entries (${linkCount} known link(s))`,
            "zh-CN": `已安装 ${canonical.length} 个技能 · ${scans.length} 个宿主，${entryCount} 个条目（已知软链 ${linkCount} 个）`,
          };
  const headline = localize(headlineText);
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
    headlineI18n: headlineText,
    evidence,
    subchecks: scans.map((scan) => hostSubcheck(scan, localize)),
    structured: {
      canonical_skills: canonical.length,
      hosts: scans.length,
      links: linkCount,
      entries: entryCount,
      attention_hosts: attention.length,
      broken_hosts: broken.length,
    },
  };
  if (status !== DoctorStatus.Pass) {
    Object.assign(
      check,
      localizedSuggestion(
        localize,
        agentRepairSummary(scans, formatCommand(identity, "skill init"), {
          omitBrokenHostNames: true,
        }),
      ),
    );
    check.suggestionRisk = agentRepairSummaryRisk(scans);
  }
  return check;
}

/** Bare-doctor / doctor-agent shared MCP registration row. */
export function checkAgentMcp(identity: Identity, localize: Localize): DoctorCheckResult {
  return buildAgentMcpCheck(identity, localize);
}

// Re-export helpers used by subcommands so they share the same primitives.
