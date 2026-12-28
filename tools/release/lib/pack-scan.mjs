import { copyFileSync, existsSync, mkdtempSync, renameSync, rmSync } from "fs";
import { tmpdir } from "os";
import { basename, dirname, join } from "path";

import { PACKAGES, readPackageJson } from "./packages.mjs";
import { pnpmPack } from "./npm.mjs";
import { run } from "./proc.mjs";

function extractTarball(tarball, tempDir, key) {
  run("tar", ["-xzf", tarball, "-C", tempDir], { stdio: "pipe" });
  const extractDir = join(tempDir, `extract-${key}`);
  renameSync(join(tempDir, "package"), extractDir);
  return extractDir;
}

export function packAndScan({ log, packages, archiveDir }) {
  const pkgs = packages ?? PACKAGES;
  const tempDir = mkdtempSync(join(tmpdir(), "bailian-release-"));
  try {
    if (archiveDir && existsSync(archiveDir)) throw new Error("Archive destination already exists");
    const scanned = [];
    for (const pkg of pkgs) {
      const json = readPackageJson(pkg);
      log(`packing ${pkg.name}@${json.version}`);
      const tarball = pnpmPack(pkg, tempDir, json);
      const extractDir = extractTarball(tarball, tempDir, pkg.key);

      log(`publint ${pkg.name}`);
      run("npx", ["--yes", "publint", extractDir]);

      log(`gitleaks ${pkg.name}`);
      run("gitleaks", ["detect", "--source", extractDir, "--no-git", "--redact"]);
      scanned.push(tarball);
    }
    if (archiveDir) {
      const staging = mkdtempSync(join(dirname(archiveDir), ".scanned-"));
      try {
        for (const file of scanned) copyFileSync(file, join(staging, basename(file)));
        renameSync(staging, archiveDir);
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
