import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { ALL_PACKAGES } from "./lib/packages.mjs";
import {
  compareVersions,
  validateReleaseDecision,
  candidateChangelog,
  substantiveChangelog,
  validateManifest,
  validatePaths,
  SKILL_MANIFESTS,
  validateSkillVersion,
  CAPABILITY_LIST,
  RELATED_DOMAINS,
  CAPABILITY_ASSETS,
  validateCapabilityAssets,
  validateCapabilityAssetRegions,
  loadCapabilityCommandIndex,
} from "./release-automation.mjs";

const base = process.env.RELEASE_BASE;
if (!/^[0-9a-f]{40}$/.test(base ?? "")) throw new Error("Invalid release base");
const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
function hasPathAtBase(path) {
  let stdout;
  try {
    stdout = execFileSync("git", ["ls-tree", "--name-only", base, "--", path], {
      encoding: "utf8",
    }).trim();
  } catch (error) {
    throw new Error("Failed to probe capability asset " + path + ": " + error.message);
  }
  return stdout === path;
}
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
if (!files.length) {
  if (process.env.RELEASE_VERSION) throw new Error("Downloaded candidate contains no changes");
  console.log("No release diff; no PR or release approval created.");
  process.exit(0);
}
validatePaths(files, process.env.CANDIDATE_MODE === "live");
const manifests = ALL_PACKAGES.map(({ dir }) => dir + "/package.json");
const version = JSON.parse(now(manifests[0])).version;
if (process.env.RELEASE_VERSION && process.env.RELEASE_VERSION !== version)
  throw new Error("Downloaded candidate version disagrees with generation");
const previous = process.env.RELEASE_PUBLISHED_VERSION;
const published = process.env.RELEASE_PUBLISHED_SHA;
if (!/^[0-9a-f]{40}$/.test(published ?? "")) throw new Error("Missing published commit");
git(["merge-base", "--is-ancestor", published, base]);
for (const file of manifests)
  if (JSON.parse(git(["show", published + ":" + file])).version !== previous)
    throw new Error("Invalid published manifests");
const policy = process.env.RELEASE_POLICY ?? "legacy";
compareVersions(previous, version, policy);
if (policy !== "legacy")
  validateReleaseDecision(now(process.env.RELEASE_BODY_FILE), previous, version, policy);
if (process.env.CANDIDATE_MODE === "live")
  for (const file of SKILL_MANIFESTS) validateSkillVersion(before(file), now(file), version);
let capabilityAssetsPresent = false;
if (process.env.CANDIDATE_MODE === "live") {
  const capabilityPresence = CAPABILITY_ASSETS.map((file) => hasPathAtBase(file));
  if (capabilityPresence.some(Boolean) && !capabilityPresence.every(Boolean))
    throw new Error("Capability list and related domains must be added together");
  capabilityAssetsPresent = capabilityPresence.every(Boolean);
}
if (capabilityAssetsPresent) {
  const beforeList = before(CAPABILITY_LIST);
  const afterList = now(CAPABILITY_LIST);
  const beforeRelated = before(RELATED_DOMAINS);
  const afterRelated = now(RELATED_DOMAINS);
  if (beforeList !== afterList || beforeRelated !== afterRelated)
    validateCapabilityAssetRegions(beforeList, afterList, beforeRelated, afterRelated);
  validateCapabilityAssets(afterList, afterRelated, {
    commands: loadCapabilityCommandIndex(),
  });
}
for (const file of manifests)
  validateManifest(JSON.parse(before(file)), JSON.parse(now(file)), version);
const dates = ["CHANGELOG.md", "CHANGELOG.zh.md"].map((file) =>
  candidateChangelog(
    git(["show", published + ":" + file]),
    before(file),
    now(file),
    version,
    previous,
    policy,
  ),
);
if (dates[0] !== dates[1]) throw new Error("Changelog dates disagree");
git(["diff", "--check", base]);
if (
  !manifests.some((file) => JSON.parse(before(file)).version !== version) &&
  !["CHANGELOG.md", "CHANGELOG.zh.md"].some((file) =>
    substantiveChangelog(before(file), now(file)),
  ) &&
  !(
    process.env.CANDIDATE_MODE === "live" &&
    (SKILL_MANIFESTS.some((file) => before(file) !== now(file)) ||
      (capabilityAssetsPresent && CAPABILITY_ASSETS.some((file) => before(file) !== now(file))))
  )
) {
  if (process.env.RELEASE_VERSION)
    throw new Error("Downloaded candidate has no substantive changes");
  console.log("Only release formatting or dates changed; no PR or approval created.");
  process.exit(0);
}
if (process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT, "version=" + version + "\n");
console.log("Prepared stable candidate " + version + " from " + base);
