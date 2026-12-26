import { ALL_PACKAGES } from "./lib/packages.mjs";
import { readRegistryTags } from "./lib/npm.mjs";
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { setTimeout as waitForDelay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const REGISTRY = "https://registry.npmjs.org";
const PACKAGE_INPUTS = [
  ["CLEANUP_CLI", "bailian-cli"],
  ["CLEANUP_CORE", "bailian-cli-core"],
  ["CLEANUP_RUNTIME", "bailian-cli-runtime"],
  ["CLEANUP_COMMANDS", "bailian-cli-commands"],
  ["CLEANUP_KSCLI", "knowledge-studio-cli"],
  ["CLEANUP_PCTX", "bailian-context"],
  ["CLEANUP_DSH", "bailian-kb-dsh"],
  ["CLEANUP_MEMO_DSH", "bailian-memo-dsh", "false"],
];

const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function isPreparedTag(tag) {
  return tag.startsWith("prepared-") && STABLE_VERSION.test(tag.slice("prepared-".length));
}

function checkPreparedTag(packageName, tag, currentTags, latest) {
  if (!STABLE_VERSION.test(currentTags.latest) || (latest && currentTags.latest !== latest))
    throw new Error("Missing or inconsistent latest on " + packageName);
  if (!Object.hasOwn(currentTags, tag)) return;
  const version = tag.slice("prepared-".length);
  if (currentTags[tag] !== version)
    throw new Error("Unexpected prepared tag target on " + packageName);
  const published = currentTags.latest.split(".").map(BigInt);
  const target = version.split(".").map(BigInt);
  const difference = target.findIndex((part, index) => part !== published[index]);
  if (difference !== -1 && target[difference] > published[difference])
    throw new Error("Prepared version is newer than latest on " + packageName);
}

function booleanInput(environment, name, fallback = "true") {
  const value = environment[name] ?? fallback;
  if (value !== "true" && value !== "false") throw new Error(`${name} must be true or false`);
  return value === "true";
}

function validateSelection({ packages, tags, dryRun }) {
  const allowedPackages = new Set(PACKAGE_INPUTS.map(([, packageName]) => packageName));
  if (!packages.length || packages.some((packageName) => !allowedPackages.has(packageName)))
    throw new Error("Select at least one supported package");
  if (!tags.length) throw new Error("Enter at least one tag");
  for (const tag of tags) {
    if (tag === "latest") throw new Error("Deleting latest is forbidden");
    if (!/^[a-z][a-z0-9-]*$/.test(tag) && !isPreparedTag(tag))
      throw new Error(`Invalid tag: ${tag}`);
  }
  if (typeof dryRun !== "boolean") throw new Error("dryRun must be a boolean");
}

export function parseCleanupInputs(environment = process.env) {
  const selection = {
    packages: PACKAGE_INPUTS.filter(([input, , fallback]) =>
      booleanInput(environment, input, fallback),
    ).map(([, packageName]) => packageName),
    tags: [...new Set((environment.CLEANUP_TAGS ?? "").split(/[\s,]+/).filter(Boolean))],
    dryRun: booleanInput(environment, "CLEANUP_DRY_RUN"),
  };
  validateSelection(selection);
  if (
    !selection.dryRun &&
    environment.GITHUB_ACTIONS === "true" &&
    environment.RELEASE_ENTRY !== "maintenance"
  ) {
    if (environment.RELEASE_ENTRY !== "manual" || !selection.tags.every(isPreparedTag))
      throw new Error("Only prepared-X.Y.Z aliases can be removed outside maintenance");
  }
  return selection;
}

function removeRegistryTag(packageName, tag) {
  // npm >=11.21 exchanges the workflow's OIDC identity; no long-lived token is supplied.
  return new Promise((resolve, reject) => {
    const child = spawn(
      "npm",
      ["dist-tag", "rm", packageName, tag, "--registry", REGISTRY, "--fetch-retries=0"],
      {
        stdio: "inherit",
        shell: false,
        timeout: 60_000,
      },
    );
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`npm dist-tag rm ${packageName} ${tag} failed (${code ?? signal})`));
    });
  });
}

async function verifyTagRemoved(packageName, tag, readTags, wait) {
  // Registry reads can lag a successful DELETE. Retry reads only, never the mutation.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const currentTags = await readTags(packageName);
    if (!Object.hasOwn(currentTags, tag)) return;
    if (attempt < 4) await wait(1000 * 2 ** attempt);
  }
  throw new Error(`Tag still exists after deletion: ${packageName} / ${tag}`);
}

function reportEntry({ packageName, tag, version, status }) {
  const message = `${status}: ${packageName} / ${tag} / ${version ?? "not present"}`;
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${message}\n`);
}

export async function cleanupNpmTags(
  selection,
  {
    readTags = readRegistryTags,
    removeTag = removeRegistryTag,
    report = reportEntry,
    wait = waitForDelay,
  } = {},
) {
  validateSelection(selection);
  const { packages, tags, dryRun } = selection;
  const plan = [];
  // A prepared alias can still be needed during a partial release. Even for a
  // subset, require the same published stable version across all seven packages.
  const preparedTags = tags.filter(isPreparedTag);
  const names = preparedTags.length ? ALL_PACKAGES.map(({ name }) => name) : packages;
  const snapshots = new Map();
  let latest;
  for (const name of names) {
    const currentTags = await readTags(name);
    for (const tag of preparedTags) checkPreparedTag(name, tag, currentTags, latest);
    latest ??= currentTags.latest;
    snapshots.set(name, currentTags);
  }
  for (const packageName of packages) {
    const currentTags = snapshots.get(packageName);
    for (const tag of tags)
      plan.push({
        packageName,
        tag,
        version: Object.hasOwn(currentTags, tag) ? currentTags[tag] : null,
      });
  }

  const results = [];
  for (const entry of plan) {
    let status = entry.version === null ? "absent" : "preview";
    if (entry.version !== null && !dryRun) {
      const currentTags = await readTags(entry.packageName);
      if (!Object.hasOwn(currentTags, entry.tag)) {
        status = "absent";
      } else {
        if (currentTags[entry.tag] !== entry.version)
          throw new Error(`Tag changed since preflight: ${entry.packageName} / ${entry.tag}`);
        if (isPreparedTag(entry.tag))
          checkPreparedTag(entry.packageName, entry.tag, currentTags, latest);
        await removeTag(entry.packageName, entry.tag);
        await verifyTagRemoved(entry.packageName, entry.tag, readTags, wait);
        status = "deleted";
      }
    }
    const result = { ...entry, status };
    results.push(result);
    report(result);
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const selection = parseCleanupInputs();
    console.log(
      selection.dryRun ? "Preview only; no tags will be deleted." : "Deleting selected tags.",
    );
    await cleanupNpmTags(selection);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
