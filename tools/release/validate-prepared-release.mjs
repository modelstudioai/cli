import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { ALL_PACKAGES } from "./lib/packages.mjs";
import {
  compareVersions,
  validateChangelog,
  validateManifest,
  validatePaths,
  SKILL_MANIFESTS,
  validateSkillVersion,
} from "./release-automation.mjs";

const base = process.env.RELEASE_BASE;
if (!/^[0-9a-f]{40}$/.test(base ?? "")) throw new Error("Invalid release base");
const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const patch = process.argv[2];
if (patch) {
  const summary = git(["apply", "--summary", patch]);
  if (/\b(?:mode change|rename|copy)\b|mode (?!100644\b)\d+/.test(summary))
    throw new Error("Release patch changes the file type or executable mode");
  const files = git(["apply", "--numstat", "-z", patch])
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const [added, removed, filename] = record.split("\t");
      if (!filename || added === "-" || removed === "-")
        throw new Error("Release patch must contain only text edits");
      return { filename, status: "modified" };
    });
  validatePaths(files, process.env.CANDIDATE_MODE === "live");
  process.exit(0);
}
const before = (path) => git(["show", base + ":" + path]);
const now = (path) => readFileSync(path, "utf8");

if (git(["rev-parse", "HEAD"]).trim() !== base) throw new Error("Agent moved the candidate base");
if (git(["ls-files", "--others", "--exclude-standard", "-z"]))
  throw new Error("Agent created unexpected untracked files");
const parts = git(["diff", "--no-renames", "--name-status", "-z", base])
  .split("\0")
  .filter(Boolean);
const names = { A: "added", D: "removed", M: "modified" };
const files = parts.flatMap((part, index) =>
  index % 2 === 0 ? [{ status: names[part], filename: parts[index + 1] }] : [],
);
validatePaths(files, process.env.CANDIDATE_MODE === "live");
const manifests = ALL_PACKAGES.map(({ dir }) => dir + "/package.json");
const version = JSON.parse(now(manifests[0])).version;
const previous = JSON.parse(before(manifests[0])).version;
compareVersions(previous, version);
if (process.env.CANDIDATE_MODE === "live")
  for (const file of SKILL_MANIFESTS) validateSkillVersion(before(file), now(file), version);
for (const file of manifests)
  validateManifest(JSON.parse(before(file)), JSON.parse(now(file)), version);
const dates = ["CHANGELOG.md", "CHANGELOG.zh.md"].map((file) =>
  validateChangelog(before(file), now(file), version),
);
if (dates[0] !== dates[1]) throw new Error("Changelog dates disagree");
git(["diff", "--check", base]);
if (process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT, "version=" + version + "\n");
console.log("Prepared stable candidate " + version + " from " + base);
