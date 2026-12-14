import { spawnSync } from "child_process";
import {
  formatCommand,
  BailianError,
  DEFAULT_INSTALL_PS1_URL,
  DEFAULT_INSTALL_SCRIPT_URL,
  defineCommand,
  ExitCode,
  getUpdateInstallMethod,
  npmGlobalInstallCommand,
  type InstallMethod,
  type CommandOutput,
} from "bailian-cli-core";

import {
  blockAutoInstall,
  compareVersion,
  fetchLatestStableVersion,
  fetchBinaryChannelVersion,
  isPrerelease,
  isValidUpdateTargetVersion,
  normalizeBinaryVersion,
  npmPackageRestoreCommand,
  performBinaryUpdate,
  clearPinnedVersion,
  performNpmPackageUpdate,
  pinRecordStatus,
  recordInstalledVersion,
  resolveStableInstallTarget,
  writePinnedVersion,
} from "bailian-cli-runtime";

const SKILL_UPDATE_CMD = "bl skill update --all";

/** Own nested output so installer and skill subprocesses cannot corrupt stdout. */
function runUpdateCommand(command: string, output: CommandOutput, jsonDiagnostics = false): Buffer {
  const child = spawnSync(command, { shell: true, stdio: ["inherit", "pipe", "pipe"] });
  const stderr = child.stderr?.toString() ?? "";
  let childFailure: Record<string, unknown> | undefined;
  for (const line of stderr.split("\n").filter(Boolean)) {
    if (jsonDiagnostics) {
      let record: Record<string, unknown> | undefined;
      try {
        const parsed: unknown = JSON.parse(line);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
          record = parsed as Record<string, unknown>;
      } catch {
        /* Older installed CLIs may emit text. */
      }
      if (record?.warning) {
        output.warning(record.warning as Parameters<CommandOutput["warning"]>[0]);
        continue;
      }
      if (record?.debug) {
        output.debug(record.debug as Parameters<CommandOutput["debug"]>[0]);
        continue;
      }
      if (record?.error) {
        if (typeof record.error === "object") {
          const failure = record.error as Record<string, unknown>;
          childFailure = Object.fromEntries(
            ["code", "message", "request_id"]
              .filter((key) => typeof failure[key] === "string" || typeof failure[key] === "number")
              .map((key) => [key, failure[key]]),
          );
        }
        output.debug({
          message: { "en-US": "Nested skill update failed.", "zh-CN": "嵌套 Skill 更新失败。" },
          code: "SKILL_UPDATE_ERROR",
          details: childFailure,
        });
        continue;
      }
    }
    if (/^npm warn\b/i.test(line)) output.warning({ message: line, code: "NPM_WARNING" });
    else output.info(line);
  }
  if (child.error || child.status !== 0) {
    throw Object.assign(
      child.error ??
        new Error(`Command failed: ${command}${stderr ? `\n${stderr.trimEnd()}` : ""}`),
      {
        stdout: child.stdout,
        stderr: child.stderr,
        status: child.status,
        signal: child.signal,
        diagnostic: childFailure,
      },
    );
  }
  return child.stdout ?? Buffer.alloc(0);
}

function skillUpdateResult(value: unknown): unknown {
  if (typeof value !== "string" && !Buffer.isBuffer(value)) return undefined;
  try {
    return JSON.parse(value.toString());
  } catch {
    return undefined;
  }
}

function updateAgentSkill(
  output: CommandOutput,
  invocation: string,
): {
  status: "updated" | "skipped";
  result?: unknown;
  exit_code?: number | null;
} {
  output.progress({ "en-US": "Updating agent skill...", "zh-CN": "正在更新 Agent Skill..." });
  try {
    // Capture the nested command's result so this invocation owns stdout.
    const childOutput = runUpdateCommand(`${SKILL_UPDATE_CMD} --output json`, output, true);
    output.info({ "en-US": "✓ Agent skill updated.", "zh-CN": "✓ Agent Skill 已更新。" });
    return { status: "updated", result: skillUpdateResult(childOutput) };
  } catch (error) {
    const failure =
      error && typeof error === "object"
        ? (error as {
            status?: number | null;
            signal?: unknown;
            diagnostic?: unknown;
            stdout?: unknown;
          })
        : undefined;
    output.warning({
      message: {
        "en-US": `Agent skill update skipped. Run manually: ${formatCommand(invocation, "skill update --all")}`,
        "zh-CN": `已跳过 Agent Skill 更新。请手动运行：${formatCommand(invocation, "skill update --all")}`,
      },
      code: "SKILL_UPDATE_SKIPPED",
      details: { exit_code: failure?.status, signal: failure?.signal, error: failure?.diagnostic },
    });
    const childOutput =
      error && typeof error === "object" && "stdout" in error ? error.stdout : undefined;
    return {
      status: "skipped",
      exit_code: failure?.status,
      result: skillUpdateResult(childOutput),
    };
  }
}

function pinClearFailure(
  localize: (copy: { "en-US": string; "zh-CN": string }) => string,
  version: string,
): BailianError {
  return new BailianError(
    localize({
      "en-US": `Version ${version} is in place, but the saved pin is still active.`,
      "zh-CN": `版本 ${version} 已经就位，但已保存的固定版本仍在生效。`,
    }),
    ExitCode.GENERAL,
    localize({
      "en-US":
        "Automatic updates stay skipped until the pin is cleared. Check that ~/.bailian is writable, then run the update again.",
      "zh-CN":
        "在固定版本被清除之前，自动更新会继续跳过。请确认 ~/.bailian 可写，然后重新执行更新。",
    }),
  );
}

function pinSaveFailure(
  localize: (copy: { "en-US": string; "zh-CN": string }) => string,
  version: string,
): BailianError {
  return new BailianError(
    localize({
      "en-US": `Version ${version} is in place, but the requested pin was not saved.`,
      "zh-CN": `版本 ${version} 已经就位，但请求的固定版本没有写入。`,
    }),
    ExitCode.GENERAL,
    localize({
      "en-US": "Check that ~/.bailian is writable, then run the update again.",
      "zh-CN": "请确认 ~/.bailian 可写，然后重新执行更新。",
    }),
  );
}

async function resolveLatest(method: InstallMethod, npmPackage: string): Promise<string | null> {
  if (method === "binary") {
    const channel = await fetchBinaryChannelVersion("latest", 5000);
    if (channel && !isPrerelease(channel)) return channel;
  }
  return fetchLatestStableVersion(5000, npmPackage);
}

function npmFailureDetail(diagnostics: string | undefined): string {
  if (!diagnostics) return "";
  const lines = diagnostics
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const tail = lines.slice(-8).join("\n");
  if (!tail) return "";
  return tail.length > 500 ? tail.slice(tail.length - 500) : tail;
}

function manualHint(
  manual: string,
  diagnostics: string | undefined,
): {
  "en-US": string;
  "zh-CN": string;
} {
  const detail = npmFailureDetail(diagnostics);
  return {
    "en-US": detail
      ? `Please run manually:\n  ${manual}\n\n${detail}`
      : `Please run manually:\n  ${manual}`,
    "zh-CN": detail ? `请手动运行：\n  ${manual}\n\n${detail}` : `请手动运行：\n  ${manual}`,
  };
}

function localRestoreHint(
  localRestore: string | undefined,
  manual: string,
  diagnostics: string | undefined,
  recoveryPaths: string[] | undefined,
): { "en-US": string; "zh-CN": string } {
  const manualText = manualHint(manual, diagnostics);
  const copies = recoveryPaths?.filter((path) => path.length > 0).join(", ");
  const localEn = localRestore ? `Restore the saved files:\n  ${localRestore}\n\n` : "";
  const localZh = localRestore ? `先恢复本地保存的文件：\n  ${localRestore}\n\n` : "";
  const copiesEn = copies ? `Leftover copies: ${copies}\n\n` : "";
  const copiesZh = copies ? `残留副本：${copies}\n\n` : "";
  return {
    "en-US": `${localEn}${copiesEn}${manualText["en-US"]}`,
    "zh-CN": `${localZh}${copiesZh}${manualText["zh-CN"]}`,
  };
}

function binaryReinstallHint(): string {
  if (process.platform === "win32") {
    return `  irm ${DEFAULT_INSTALL_PS1_URL} | iex\n`;
  }
  return `  curl -fsSL ${DEFAULT_INSTALL_SCRIPT_URL} | bash\n`;
}

export default defineCommand({
  description: {
    "en-US": "Update the CLI to the latest or a specified version",
    "zh-CN": "将 CLI 更新到最新版本或指定版本",
  },
  auth: "none",
  usageArgs: "[--to <version>]",
  flags: {
    to: {
      type: "string",
      valueHint: "<version>",
      description: {
        "en-US":
          "Install this exact version instead of the latest and pin it until the next update without --to",
        "zh-CN": "安装指定版本而不是最新版本，并固定该版本，直到不带 --to 的下次更新",
      },
    },
  },
  exampleArgs: ["", "--to 0.1.14"],
  validate(flags) {
    if (flags.to === undefined) return undefined;
    if (!flags.to.trim()) return "--to requires a non-empty version";
    if (!isValidUpdateTargetVersion(flags.to)) {
      return `--to must be a semver version (e.g. 1.13.0, v1.13.0, 0.0.0-beta-<sha>-<YYYYMMDDHHMM>), got: ${flags.to.trim()}`;
    }
    return undefined;
  },
  async run(ctx) {
    const { identity } = ctx;
    const skillCommandPrefix = identity.commandInvocation ? formatCommand(identity) : "bl";
    const npmPackage = identity.npmPackage;
    const binName = identity.binName;
    const currentVersion = identity.version;
    const method = getUpdateInstallMethod(identity);
    const requestedTo = ctx.flags.to?.trim();
    const pinnedVersion = requestedTo ? normalizeBinaryVersion(requestedTo) : undefined;
    const info = (english: string, chinese: string) =>
      ctx.output.info({ "en-US": english, "zh-CN": chinese });
    info(`Current version: ${currentVersion}`, `当前版本：${currentVersion}`);
    info(`Install method: ${method}`, `安装方式：${method}`);
    if (pinnedVersion) info(`Target version: ${pinnedVersion}`, `目标版本：${pinnedVersion}`);
    else ctx.output.progress({ "en-US": "Checking for updates...", "zh-CN": "正在检查更新..." });

    if (method === "brew" || method === "winget") {
      const command =
        method === "brew" ? "brew upgrade bailian-cli" : "winget upgrade Aliyun.BailianCLI";
      const lines = [
        ctx.localize({
          "en-US": `This CLI was installed via ${method}. Update with:`,
          "zh-CN": `此 CLI 通过 ${method} 安装。请使用以下命令更新：`,
        }),
        `  ${command}`,
      ];
      if (pinnedVersion)
        lines.push(
          ctx.localize({
            "en-US": `Note: --to is not supported for ${method} installs.`,
            "zh-CN": `注意：${method} 安装不支持 --to。`,
          }),
        );
      ctx.output.result(
        {
          status: "manual",
          current_version: currentVersion,
          install_method: method,
          upgrade_command: command,
          ...(pinnedVersion ? { target_version: pinnedVersion } : {}),
        },
        { text: lines.join("\n") },
      );
      return;
    }

    const finishUpToDate = (version: string) => {
      if (pinnedVersion) {
        if (!writePinnedVersion(pinnedVersion, npmPackage)) {
          throw pinSaveFailure((copy) => ctx.localize(copy), version);
        }
      } else if (!clearPinnedVersion(npmPackage)) {
        throw pinClearFailure((copy) => ctx.localize(copy), version);
      }
      const skillUpdate =
        method === "npm" ? updateAgentSkill(ctx.output, skillCommandPrefix) : undefined;
      const message = ctx.localize(
        pinnedVersion
          ? {
              "en-US": `✓ Already at ${currentVersion}.`,
              "zh-CN": `✓ 当前已是 ${currentVersion}。`,
            }
          : {
              "en-US": `✓ Already up to date (${currentVersion}).`,
              "zh-CN": `✓ 当前已是最新版本（${currentVersion}）。`,
            },
      );
      ctx.output.result(
        {
          status: "up-to-date",
          current_version: currentVersion,
          target_version: version,
          install_method: method,
          ...(skillUpdate ? { skill_update: skillUpdate } : {}),
        },
        { text: message },
      );
    };

    if (method === "binary") {
      const targetVersion = pinnedVersion ?? (await resolveLatest(method, npmPackage));
      if (!targetVersion)
        throw new BailianError(
          ctx.localize({
            "en-US": "Could not determine the latest version.",
            "zh-CN": "无法确定最新版本。",
          }),
          ExitCode.GENERAL,
          ctx.localize({
            "en-US": "Check network access, or pass --to <version>.",
            "zh-CN": "请检查网络连接，或传入 --to <version>。",
          }),
        );
      if (targetVersion === currentVersion) {
        finishUpToDate(targetVersion);
        return;
      }
      if (!pinnedVersion) info(`Latest version: ${targetVersion}`, `最新版本：${targetVersion}`);
      ctx.output.progress({
        "en-US": "Updating via binary channel...",
        "zh-CN": "正在通过二进制渠道更新...",
      });
      let installedVersion: string;
      try {
        installedVersion = await performBinaryUpdate(targetVersion);
        recordInstalledVersion(installedVersion, npmPackage);
      } catch (error) {
        blockAutoInstall(targetVersion, npmPackage);
        const reinstall =
          error instanceof BailianError && error.hint
            ? error.hint.replace(/^Re-run:\s*/i, "")
            : binaryReinstallHint().trim();
        throw new BailianError(
          ctx.localize({
            "en-US": "Automatic binary update failed.",
            "zh-CN": "自动二进制更新失败。",
          }),
          ExitCode.GENERAL,
          ctx.localize({
            "en-US": `Re-run the install script:\n  ${reinstall}`,
            "zh-CN": `请重新运行安装脚本：\n  ${reinstall}`,
          }),
          { cause: error },
        );
      }
      if (pinnedVersion) {
        if (!writePinnedVersion(pinnedVersion, npmPackage)) {
          throw pinSaveFailure((copy) => ctx.localize(copy), installedVersion);
        }
      } else if (!clearPinnedVersion(npmPackage)) {
        throw pinClearFailure((copy) => ctx.localize(copy), installedVersion);
      }
      const skillUpdate = updateAgentSkill(ctx.output, skillCommandPrefix);
      ctx.output.result(
        {
          status: "updated",
          current_version: currentVersion,
          target_version: targetVersion,
          version: installedVersion,
          install_method: method,
          skill_update: skillUpdate,
        },
        {
          text: ctx.localize({
            "en-US": `✓ Update complete: ${currentVersion} → ${installedVersion}`,
            "zh-CN": `✓ 更新完成：${currentVersion} → ${installedVersion}`,
          }),
        },
      );
      return;
    }

    let targetVersion: string;
    let replaceUnpublished = false;
    if (pinnedVersion) targetVersion = pinnedVersion;
    else {
      if (pinRecordStatus(npmPackage) === "unreadable") {
        throw new BailianError(
          ctx.localize({
            "en-US": "The saved pin could not be read. Nothing was installed.",
            "zh-CN": "已保存的固定版本读不出来。未安装任何版本。",
          }),
          ExitCode.GENERAL,
          ctx.localize({
            "en-US": "Check that ~/.bailian is readable, then run the update again.",
            "zh-CN": "请确认 ~/.bailian 可读，然后重新执行更新。",
          }),
        );
      }
      const resolved = await resolveStableInstallTarget(5000, npmPackage, currentVersion);
      if (resolved.status !== "stable") {
        const message = ctx.localize(
          resolved.status === "none"
            ? {
                "en-US": "No stable release is published. A pre-release was not installed.",
                "zh-CN": "没有已发布的正式版。未安装预发布版本。",
              }
            : resolved.status === "unavailable"
              ? {
                  "en-US":
                    "The latest tag is a pre-release, and the stable release list could not be read. Nothing was installed.",
                  "zh-CN": "latest 标签是预发布版本，且正式版列表没有读到。未安装任何版本。",
                }
              : {
                  "en-US": "Could not read the latest release. Nothing was installed.",
                  "zh-CN": "没有读到最新版本。未安装任何版本。",
                },
        );
        ctx.output.result(
          {
            status: "unchanged",
            current_version: currentVersion,
            install_method: method,
            reason: resolved.status,
          },
          { text: message },
        );
        return;
      }
      targetVersion = resolved.version;
      replaceUnpublished = resolved.unpublished === true;
      if (compareVersion(currentVersion, targetVersion) > 0 && !replaceUnpublished) {
        if (!clearPinnedVersion(npmPackage)) {
          throw pinClearFailure((copy) => ctx.localize(copy), currentVersion);
        }
        ctx.output.result(
          {
            status: "unchanged",
            current_version: currentVersion,
            target_version: targetVersion,
            install_method: method,
            reason: "ahead",
          },
          {
            text: ctx.localize({
              "en-US": `Installed ${currentVersion} is newer than ${targetVersion}. It was left unchanged.`,
              "zh-CN": `已安装的 ${currentVersion} 新于 ${targetVersion}。没有改动。`,
            }),
          },
        );
        return;
      }
    }
    if (!pinnedVersion) info(`Latest version: ${targetVersion}`, `最新版本：${targetVersion}`);
    const outcome = await performNpmPackageUpdate({
      npmPackage,
      binName,
      targetVersion,
      currentVersion,
      mode: "explicit",
      pin: pinnedVersion ?? null,
      ...(replaceUnpublished ? { allowDowngrade: true } : {}),
      runningEntry: process.argv[1],
      onBeforeInstall: () => {
        const restoreCommand = npmPackageRestoreCommand(npmPackage);
        ctx.output.progress({
          "en-US": `Updating ${npmPackage} via npm...`,
          "zh-CN": `正在通过 npm 更新 ${npmPackage}...`,
        });
        info(
          `If the command does not start after this, restore the saved files: ${restoreCommand}`,
          `如果更新后命令无法启动，恢复本次保存的文件：${restoreCommand}`,
        );
      },
    });
    if (targetVersion && (outcome.status === "rolled-back" || outcome.status === "failed")) {
      blockAutoInstall(targetVersion, npmPackage);
    }
    if (outcome.status === "failed" && outcome.reason === "pin-failed") {
      throw pinSaveFailure((copy) => ctx.localize(copy), outcome.version ?? currentVersion);
    }
    if (outcome.status === "failed" && outcome.reason === "pin-clear-failed") {
      throw pinClearFailure((copy) => ctx.localize(copy), outcome.version ?? currentVersion);
    }
    if (outcome.status === "skipped" && outcome.reason === "current") {
      const installed = outcome.version ?? targetVersion;
      const skillUpdate = updateAgentSkill(ctx.output, skillCommandPrefix);
      const message = ctx.localize(
        pinnedVersion
          ? {
              "en-US": `✓ Already at ${installed}.`,
              "zh-CN": `✓ 当前已是 ${installed}。`,
            }
          : {
              "en-US": `✓ Already up to date (${installed}).`,
              "zh-CN": `✓ 当前已是最新版本（${installed}）。`,
            },
      );
      ctx.output.result(
        {
          status: "up-to-date",
          current_version: currentVersion,
          target_version: installed,
          install_method: method,
          ...(skillUpdate ? { skill_update: skillUpdate } : {}),
        },
        { text: message },
      );
      return;
    }
    if (outcome.status === "skipped" && outcome.reason === "ahead") {
      ctx.output.result(
        {
          status: "unchanged",
          current_version: currentVersion,
          target_version: targetVersion,
          install_method: method,
          reason: "ahead",
        },
        {
          text: ctx.localize({
            "en-US": `The installed package is ${outcome.version ?? "newer"}, which is ahead of ${targetVersion}. It was left unchanged.`,
            "zh-CN": `已安装的版本是 ${outcome.version ?? "更新的版本"}，新于 ${targetVersion}。没有改动。`,
          }),
        },
      );
      return;
    }
    const manualVersion =
      (outcome.reason === "restore-failed" ||
        outcome.reason === "restore-unverified" ||
        outcome.reason === "restore-split" ||
        outcome.reason === "identity-changed") &&
      outcome.version
        ? outcome.version
        : targetVersion;
    const manual = npmGlobalInstallCommand(npmPackage, manualVersion ?? currentVersion);
    if (outcome.currentEntryUnchanged && outcome.status === "updated") {
      info(
        "The global package was updated. This running command is a different installation and was not replaced.",
        "全局包已更新。当前这条命令来自另一份安装，没有被替换。",
      );
    }
    if (outcome.version && !outcome.currentEntryUnchanged && outcome.status === "updated")
      recordInstalledVersion(outcome.version, npmPackage);
    if (outcome.status === "updated") {
      const skillUpdate = updateAgentSkill(ctx.output, skillCommandPrefix);
      ctx.output.result(
        {
          status: "updated",
          current_version: currentVersion,
          ...(targetVersion ? { target_version: targetVersion } : {}),
          ...(outcome.version ? { version: outcome.version } : {}),
          install_method: method,
          skill_update: skillUpdate,
        },
        {
          text: ctx.localize(
            outcome.version
              ? {
                  "en-US": `✓ Update complete: ${currentVersion} → ${outcome.version}`,
                  "zh-CN": `✓ 更新完成：${currentVersion} → ${outcome.version}`,
                }
              : { "en-US": "✓ Update complete.", "zh-CN": "✓ 更新完成。" },
          ),
        },
      );
      return;
    }
    if (outcome.status === "scheduled") {
      throw new BailianError(
        ctx.localize({
          "en-US": `Update wrote ${outcome.version ?? targetVersion}, but this process could not confirm it.`,
          "zh-CN": `更新写入了 ${outcome.version ?? targetVersion}，但本次进程没能核对。`,
        }),
        ExitCode.GENERAL,
        ctx.localize({
          "en-US":
            "Open a new terminal and run the command again. The saved files can still be restored.",
          "zh-CN": "请新开终端再运行一次。已保存的文件仍可恢复。",
        }),
      );
    }
    if (outcome.status === "rolled-back") {
      const restored = outcome.version ?? currentVersion;
      ctx.output.result(
        {
          status: "restored",
          current_version: currentVersion,
          version: restored,
          install_method: method,
        },
        {
          text: ctx.localize({
            "en-US": `Restored ${restored}. ${targetVersion} was not left installed.`,
            "zh-CN": `已恢复到 ${restored}。${targetVersion} 没有留在磁盘上。`,
          }),
        },
      );
      return;
    }
    if (outcome.status === "locked") {
      ctx.output.result(
        {
          status: "unchanged",
          current_version: currentVersion,
          install_method: method,
          reason: "locked",
        },
        {
          text: ctx.localize({
            "en-US": "Another update is already installing this package. Nothing was changed.",
            "zh-CN": "已有一次更新正在安装这个包。没有改动。",
          }),
        },
      );
      return;
    }
    if (outcome.reason === "restore-unverified") {
      const restored = outcome.diskVersion ?? outcome.version ?? currentVersion;
      throw new BailianError(
        ctx.localize({
          "en-US": `Update put ${restored} back, but that command did not start.`,
          "zh-CN": `已把文件换回 ${restored}，但换回后的命令没有启动。`,
        }),
        ExitCode.GENERAL,
        ctx.localize(
          localRestoreHint(
            outcome.localRestore,
            manual,
            outcome.diagnostics,
            outcome.recoveryPaths,
          ),
        ),
      );
    }
    if (outcome.reason === "restore-split") {
      const onDisk = outcome.diskVersion ?? "unknown";
      throw new BailianError(
        ctx.localize({
          "en-US": `Update left mixed files. package.json is ${onDisk}. The command entry may be a different version.`,
          "zh-CN": `更新留下了不一致的文件。package.json 是 ${onDisk}，命令入口可能不是这个版本。`,
        }),
        ExitCode.GENERAL,
        ctx.localize(
          localRestoreHint(
            outcome.localRestore,
            manual,
            outcome.diagnostics,
            outcome.recoveryPaths,
          ),
        ),
      );
    }
    throw new BailianError(
      ctx.localize(
        outcome.reason === "restore-failed" || outcome.reason === "identity-changed"
          ? {
              "en-US": `Update failed. ${outcome.diskVersion ?? "The new version"} is still installed, and ${outcome.version ?? "the previous version"} was not restored. The command may not start.`,
              "zh-CN": `更新失败。磁盘上仍是 ${outcome.diskVersion ?? "新版本"}，没有恢复到 ${outcome.version ?? "升级前版本"}。当前命令可能无法启动。`,
            }
          : outcome.reason === "no-local-backup"
            ? {
                "en-US": `The installed files for ${currentVersion} could not be saved locally, so nothing was changed.`,
                "zh-CN": `没能把 ${currentVersion} 的已安装文件留在本地，因此没有改动。`,
              }
            : outcome.reason === "lock-unavailable"
              ? {
                  "en-US": "Could not lock the npm install, so nothing was changed.",
                  "zh-CN": "没能锁住这次 npm 安装，因此没有改动。",
                }
              : { "en-US": "Update failed.", "zh-CN": "更新失败。" },
      ),
      ExitCode.GENERAL,
      ctx.localize(
        outcome.reason === "restore-failed" || outcome.reason === "identity-changed"
          ? localRestoreHint(
              outcome.localRestore,
              manual,
              outcome.diagnostics,
              outcome.recoveryPaths,
            )
          : manualHint(manual, outcome.diagnostics),
      ),
    );
  },
});
