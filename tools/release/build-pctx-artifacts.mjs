#!/usr/bin/env node
/**
 * Build, scan, smoke-test, and package `bailian-context` (`pctx`) artifacts:
 *   1. Builds `bailian-cli-core` + `bailian-context` and runs unit tests;
 *   2. Packs `bailian-context-<ver>.tgz` and scans it with `publint` + `gitleaks`;
 *   3. Compiles standalone 5-platform `pctx` binaries with `bun build --compile`
 *      (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `windows-x64`),
 *      re-signs Mach-O binaries via `rcodesign`, smoke-tests the host binary,
 *      packs `.tar.gz` + `.zip`, and writes `SHA256SUMS`.
 *
 * Used by `.github/workflows/publish.yml` (`mode=pctx-artifacts`).
 */
import { createHash } from "node:crypto";
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { BINARY_TARGETS, unixTarTarget } from "./lib/binary-build.mjs";
import { signDarwinAdhoc } from "./lib/binary-codesign.mjs";
import { ensureTar, tarOne } from "./lib/binary-tar.mjs";
import { ensureZip, zipOne } from "./lib/binary-zip.mjs";
import { pnpmPack } from "./lib/npm.mjs";
import { packAndScan } from "./lib/pack-scan.mjs";
import { PCTX_PACKAGE, ROOT, readPackageJson, tarballFileName } from "./lib/packages.mjs";
import { run } from "./lib/proc.mjs";

const BINARY_COMPILE = fileURLToPath(new URL("./lib/binary-compile.mjs", import.meta.url));
const PCTX_ENTRY = join(ROOT, "packages/bailian-context/src/cli/main.ts");
const DEFAULT_OUTDIR = join(ROOT, "dist-pctx");

function log(message = "") {
  process.stdout.write(`${message}\n`);
}

function step(message) {
  log(`\n==> ${message}`);
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function pctxInnerName(version, { os, arch, exe }) {
  return `pctx-${version}-${os}-${arch}${exe ? ".exe" : ""}`;
}

export function pctxZipAssetName(version, { os, arch }) {
  return `pctx-${version}-${os}-${arch}.zip`;
}

export function pctxTarAssetName(version, { os, arch }) {
  return `pctx-${version}-${os}-${arch}.tar.gz`;
}

function compilePctxTarget(target, version, outdir) {
  const innerName = pctxInnerName(version, target);
  const innerPath = join(outdir, innerName);
  log(`compile ${target.bunTarget} → ${innerName}`);

  const result = spawnSync(
    "bun",
    [BINARY_COMPILE, "--entry", PCTX_ENTRY, "--outfile", innerPath, "--target", target.bunTarget],
    { cwd: ROOT, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || "");
    throw new Error(`Bun compile failed for ${target.bunTarget}`);
  }
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  chmodSync(innerPath, 0o755);
  if (target.os === "darwin") signDarwinAdhoc(innerPath, { log });
  return { innerName, innerPath, os: target.os, arch: target.arch, exe: target.exe };
}

function smokeTestHostPctx(compiled, expectedVersion) {
  const hostOs = process.platform === "win32" ? "windows" : process.platform;
  const host = compiled.find((item) => item.os === hostOs && item.arch === process.arch);
  if (!host) return;
  log(`smoke test ${host.innerName} --version`);
  const res = spawnSync(host.innerPath, ["--version"], { encoding: "utf-8" });
  if (res.status !== 0 || !res.stdout.trim().includes(expectedVersion)) {
    process.stderr.write(res.stderr || res.stdout || "");
    throw new Error(
      `smoke test failed: ${host.innerName} --version (expected ${expectedVersion}, got ${res.stdout.trim()})`,
    );
  }
}

export function buildPctxArtifacts({
  outdir = DEFAULT_OUTDIR,
  hostOnly = false,
  skipBinary = false,
} = {}) {
  const resolvedOut = resolve(outdir);
  rmSync(resolvedOut, { recursive: true, force: true });
  mkdirSync(resolvedOut, { recursive: true });

  const pkgJson = readPackageJson(PCTX_PACKAGE);
  const version = pkgJson.version;

  step("build bailian-cli-core + bailian-context");
  run("pnpm", ["--filter", "bailian-cli-core", "run", "build"], { cwd: ROOT });
  run("pnpm", ["--filter", PCTX_PACKAGE.name, "run", "build"], { cwd: ROOT });

  step("check & test bailian-context");
  run("pnpm", ["--filter", PCTX_PACKAGE.name, "run", "check"], { cwd: ROOT });
  run("pnpm", ["--filter", PCTX_PACKAGE.name, "run", "test"], { cwd: ROOT });

  step("pack + scan bailian-context (publint, gitleaks)");
  packAndScan({ log, packages: [PCTX_PACKAGE] });

  const tarballPath = pnpmPack(PCTX_PACKAGE, resolvedOut, pkgJson);
  const tgzName = tarballFileName(PCTX_PACKAGE.name, version);
  const checksumLines = [`${sha256File(tarballPath)}  ${tgzName}`];

  if (!skipBinary) {
    step(`compile standalone pctx binaries (${version})`);
    ensureZip();
    const hostOs = process.platform === "win32" ? "windows" : process.platform;
    const targets = hostOnly
      ? BINARY_TARGETS.filter((t) => t.os === hostOs && t.arch === process.arch)
      : BINARY_TARGETS;
    if (targets.some((t) => unixTarTarget(t))) ensureTar();

    const compiled = targets.map((t) => compilePctxTarget(t, version, resolvedOut));
    smokeTestHostPctx(compiled, version);

    for (const item of compiled) {
      if (unixTarTarget(item)) {
        const tarMeta = tarOne(item, {
          outdir: resolvedOut,
          tarFileName: pctxTarAssetName(version, item),
          log,
        });
        checksumLines.push(`${tarMeta.sha256}  ${tarMeta.fileName}`);
      }
      const zipMeta = zipOne(item, {
        outdir: resolvedOut,
        zipFileName: pctxZipAssetName(version, item),
        log,
      });
      checksumLines.push(`${zipMeta.sha256}  ${zipMeta.fileName}`);
    }
  }

  cpSync(join(ROOT, "packages/bailian-context/dist/pctx.mjs"), join(resolvedOut, "pctx.mjs"));
  chmodSync(join(resolvedOut, "pctx.mjs"), 0o755);
  checksumLines.push(`${sha256File(join(resolvedOut, "pctx.mjs"))}  pctx.mjs`);

  writeFileSync(join(resolvedOut, "SHA256SUMS"), `${checksumLines.join("\n")}\n`);
  log(`\npctx artifacts ready in ${resolvedOut}:`);
  for (const line of checksumLines) log(`  ${line}`);
  return { version, outdir: resolvedOut };
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      outdir: { type: "string" },
      host: { type: "boolean", default: false },
      "skip-binary": { type: "boolean", default: false },
    },
    allowPositionals: false,
  });
  try {
    buildPctxArtifacts({
      outdir: values.outdir,
      hostOnly: values.host,
      skipBinary: values["skip-binary"],
    });
  } catch (error) {
    process.stderr.write(`\nbuild-pctx-artifacts failed: ${error.message}\n`);
    process.exit(1);
  }
}
