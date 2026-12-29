import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { ALL_PACKAGES } from "./lib/packages.mjs";
import { compareVersions, policyDecision, startPolicy } from "./release-policy.mjs";
import { publishedStable } from "./lib/published-stable.mjs";

const ACTIONS_BOT = "github-actions[bot]";
const BRANCH = /^release\/agent-test(-preview)?\/([0-9a-f]{40})-([sr])([1-9][0-9]*)$/;
const SHA = /^[0-9a-f]{40}$/;
const NUMBER = /^[1-9][0-9]*$/;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
// Repository-wide run history identifies the retired Start by its immutable ID.
const OLD_START = "449307191";
const LEGACY_TITLE = "准备正式版发布 PR";
const RESTART_MARKER = "<!-- stable-release:restart -->";
const MANIFESTS = ALL_PACKAGES.map(({ dir }) => dir + "/package.json");
const CHANGELOGS = ["CHANGELOG.md", "CHANGELOG.zh.md"];
const REQUIRED_FILES = [...MANIFESTS, ...CHANGELOGS];
const REVIEW_STATES = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

export function releaseToolEnvironment() {
  const environment = {};
  for (const name of [
    "PATH",
    "HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "SystemRoot",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
  ]) {
    if (process.env[name]) environment[name] = process.env[name];
  }
  return environment;
}

function validNumber(number) {
  requireThat(NUMBER.test(String(number)), "Invalid workflow run or PR number");
  return String(number);
}

function validSha(sha) {
  requireThat(SHA.test(sha ?? ""), "Expected a full commit SHA");
  return sha;
}

function out(name, value) {
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, name + "=" + value + "\n");
}

function log(message) {
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + "\n");
}

export function makeGithub({ repository, token, apiUrl = "https://api.github.com" }) {
  requireThat(
    /^[\w.-]+\/[\w.-]+$/.test(repository ?? "") && token,
    "GitHub repository and token are required",
  );
  const root = new URL(apiUrl);
  const prefix = "/repos/" + repository;

  async function request(path, method = "GET", body) {
    const isPageLink = path.startsWith("https://");
    const url = new URL(isPageLink ? path : prefix + path, root);
    requireThat(
      url.origin === root.origin && (isPageLink || url.pathname.startsWith(prefix + "/")),
      "Unexpected API URL",
    );
    const options = {
      method,
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(20_000),
    };
    if (method !== "GET" && body !== undefined) options.body = JSON.stringify(body);
    const response = await fetch(url, options);
    if (!response.ok) {
      const error = new Error(method + " " + url.pathname + " failed (" + response.status + ")");
      error.status = response.status;
      throw error;
    }
    const payload = await response.text();
    return {
      data: payload ? JSON.parse(payload) : null,
      next: response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1],
    };
  }

  return {
    get: async (path) => (await request(path)).data,
    write: async (path, method, data) => (await request(path, method, data)).data,
    async list(path, key) {
      const items = [];
      let next = path + (path.includes("?") ? "&" : "?") + "per_page=100";
      while (next) {
        const response = await request(next);
        items.push(...(key ? response.data[key] : response.data));
        next = response.next;
      }
      return items;
    },
  };
}

export function candidate(pr, { repository, bot, preview = false }) {
  if (
    pr.user?.type !== "Bot" ||
    pr.user.login !== bot ||
    pr.base?.ref !== "main" ||
    pr.base.repo?.full_name !== repository ||
    pr.head?.repo?.full_name !== repository
  )
    return null;
  const metadata = parseReleaseBranch(pr.head.ref);
  return metadata?.preview === preview ? metadata : null;
}

function parseReleaseBranch(branch) {
  const match = BRANCH.exec(branch);
  return match
    ? { preview: Boolean(match[1]), base: match[2], kind: match[3], key: match[4] }
    : null;
}

export const SKILL_MANIFESTS = [
  "skills/bailian-cli/SKILL.md",
  "skills/bailian-eval/SKILL.md",
  "skills/bailian-finetune/SKILL.md",
  "skills/bailian-gen/SKILL.md",
  "skills/bailian-knowledge/SKILL.md",
  "skills/bailian-managed-agent/SKILL.md",
  "skills/bailian-memory/SKILL.md",
  "skills/bailian-opd/SKILL.md",
  "skills/bailian-ops/SKILL.md",
  "skills/bailian-protocol/SKILL.md",
  "skills/bailian-sandbox/SKILL.md",
  "skills/bailian-usage-and-billing/SKILL.md",
  "skills/bailian-web-search/SKILL.md",
];

export const CAPABILITY_LIST = "skills/bailian-protocol/references/guides/capability-list.md";
export const RELATED_DOMAINS = "skills/bailian-protocol/references/guides/related-domains.md";
export const CAPABILITY_ASSETS = [CAPABILITY_LIST, RELATED_DOMAINS];
const CAPABILITY_DOMAIN_SKILLS = new Set(
  SKILL_MANIFESTS.map((path) => path.slice("skills/".length, -"/SKILL.md".length)),
);

// Data-contract helpers for capability assets. Assumes ordinary GFM tables from the
// release Agent — not a CommonMark security parser.
const ENTRY_COUNT_LINE = /^(Capability list[^\n]*\()\d+( entries\))/m;

function splitMarkdownTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let current = "";
  for (let index = 0; index < trimmed.length; index++) {
    if (trimmed[index] === "\\" && trimmed[index + 1] === "|") {
      current += "|";
      index += 1;
      continue;
    }
    if (trimmed[index] === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += trimmed[index];
  }
  cells.push(current.trim());
  return cells;
}

// GFM: 4+ space (or tab) indent is an indented code block, not a table row.
function isMarkdownTableLine(raw) {
  if (/^ {4}|^\t/.test(raw)) return false;
  return raw.trim().includes("|");
}

function markdownTable(section, heading) {
  const start = section.indexOf(heading);
  requireThat(start >= 0, "Missing capability table: " + heading);
  requireThat(section.indexOf(heading, start + 1) < 0, "Duplicate capability table: " + heading);
  const body = section.slice(start + heading.length).split(/\n## /, 1)[0];
  const rows = [];
  let inTable = false;
  let tableEnded = false;
  for (const raw of body.split("\n")) {
    if (!raw.trim()) {
      if (inTable) {
        inTable = false;
        tableEnded = true;
      }
      continue;
    }
    if (isMarkdownTableLine(raw)) {
      requireThat(!tableEnded, "Disconnected capability table rows in " + heading.trim());
      inTable = true;
      const line = raw.trim();
      rows.push(splitMarkdownTableRow(line.startsWith("|") ? line : "|" + line));
      continue;
    }
    if (inTable) requireThat(false, "Unrecognized capability table row: " + raw.trim());
  }
  return rows;
}

function splitHeadingSection(text, heading) {
  const start = text.indexOf(heading);
  requireThat(start >= 0, "Missing capability table: " + heading);
  requireThat(text.indexOf(heading, start + 1) < 0, "Duplicate capability table: " + heading);
  const bodyStart = start + heading.length;
  const rest = text.slice(bodyStart);
  const cut = rest.search(/\n## /);
  return {
    head: text.slice(0, bodyStart),
    body: cut < 0 ? rest : rest.slice(0, cut),
    tail: cut < 0 ? "" : rest.slice(cut),
  };
}

// Mask only the first table under a known heading; later pipe lines stay in the lock shell.
function replaceParsedTable(text, heading, placeholder) {
  const { head, body, tail } = splitHeadingSection(text, heading);
  const lines = body.split("\n");
  const out = [];
  let inTable = false;
  let tableEnded = false;
  let replaced = false;
  for (const line of lines) {
    if (!line.trim()) {
      if (inTable) {
        inTable = false;
        tableEnded = true;
      }
      out.push(line);
      continue;
    }
    if (isMarkdownTableLine(line)) {
      if (tableEnded) {
        out.push(line);
        continue;
      }
      if (!inTable) {
        out.push(placeholder);
        inTable = true;
        replaced = true;
      }
      continue;
    }
    if (inTable) {
      inTable = false;
      tableEnded = true;
    }
    out.push(line);
  }
  requireThat(replaced, "Missing capability markdown table: " + heading.trim());
  return head + out.join("\n") + tail;
}

function capabilityListLockedShell(text) {
  requireThat(ENTRY_COUNT_LINE.test(text), "Capability list must declare (N entries)");
  let shell = text.replace(ENTRY_COUNT_LINE, "$1[[ENTRY_COUNT]]$2");
  shell = shell.replace(/^Snapshot baseline:.*$/m, "[[SNAPSHOT]]");
  shell = replaceParsedTable(shell, "## Full-pull section titles (hard)\n", "[[FULL_PULL_TABLE]]");
  return replaceParsedTable(shell, "## Capability rows\n", "[[TABLE]]");
}

function relatedDomainsLockedShell(text) {
  return replaceParsedTable(text, "# Related capability domains", "[[PREFER_TABLE]]");
}

function capabilityAssetFile(path, root) {
  const absolutePath = resolve(path);
  const relativePath = relative(resolve(root), absolutePath);
  const stats = lstatSync(absolutePath);
  const assetRelativePath = relative(realpathSync(root), realpathSync(absolutePath));
  if (
    !relativePath ||
    relativePath === ".." ||
    relativePath.startsWith(".." + sep) ||
    isAbsolute(relativePath) ||
    !stats.isFile() ||
    stats.nlink !== 1 ||
    assetRelativePath === ".." ||
    assetRelativePath.startsWith(".." + sep) ||
    isAbsolute(assetRelativePath)
  ) {
    throw new Error(
      "Capability asset must be a regular file inside the workspace: " + absolutePath,
    );
  }
  return { path: absolutePath, stats };
}

function openCapabilityAssetFile(path, root, flags) {
  const asset = capabilityAssetFile(path, root);
  const descriptor = openSync(asset.path, flags | (constants.O_NOFOLLOW ?? 0));
  try {
    const stats = fstatSync(descriptor);
    const assetRelativePath = relative(realpathSync(root), realpathSync(asset.path));
    if (
      !stats.isFile() ||
      stats.nlink !== 1 ||
      stats.dev !== asset.stats.dev ||
      stats.ino !== asset.stats.ino ||
      assetRelativePath === ".." ||
      assetRelativePath.startsWith(".." + sep) ||
      isAbsolute(assetRelativePath)
    ) {
      throw new Error("Capability asset changed before formatting: " + asset.path);
    }
    return { descriptor };
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

export function readCapabilityAssetFile(path, root = process.cwd()) {
  const { descriptor } = openCapabilityAssetFile(path, root, constants.O_RDONLY);
  try {
    return readFileSync(descriptor, "utf8");
  } finally {
    closeSync(descriptor);
  }
}

function readCapabilityAssetDescriptor(descriptor, size) {
  const buffer = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const bytesRead = readSync(descriptor, buffer, offset, size - offset, offset);
    if (bytesRead === 0) throw new Error("Capability asset changed while reading");
    offset += bytesRead;
  }
  return buffer.toString("utf8");
}

function assertCapabilityAssetIdentity(path, root, descriptor) {
  const absolutePath = resolve(path);
  let current;
  try {
    current = openCapabilityAssetFile(absolutePath, root, constants.O_RDONLY);
  } catch {
    throw new Error("Capability asset changed after formatting: " + absolutePath);
  }
  try {
    const stats = fstatSync(descriptor);
    const currentStats = fstatSync(current.descriptor);
    if (stats.dev !== currentStats.dev || stats.ino !== currentStats.ino) {
      throw new Error("Capability asset changed after formatting: " + absolutePath);
    }
  } finally {
    closeSync(current.descriptor);
  }
}

export function writeCapabilityAssetFile(path, content, root = process.cwd(), expectedBefore) {
  const absolutePath = resolve(path);
  const { descriptor } = openCapabilityAssetFile(absolutePath, root, constants.O_RDWR);
  try {
    const stats = fstatSync(descriptor);
    const before = readCapabilityAssetDescriptor(descriptor, stats.size);
    const currentStats = fstatSync(descriptor);
    if (
      currentStats.size !== stats.size ||
      currentStats.nlink !== 1 ||
      currentStats.dev !== stats.dev ||
      currentStats.ino !== stats.ino
    ) {
      throw new Error("Capability asset changed before formatting: " + absolutePath);
    }
    if (before !== expectedBefore)
      throw new Error("Capability asset changed before formatting: " + absolutePath);
    if (before !== content) {
      ftruncateSync(descriptor, 0);
      writeFileSync(descriptor, content);
      if (fstatSync(descriptor).size !== Buffer.byteLength(content))
        throw new Error("Capability asset changed after formatting: " + absolutePath);
    }
    assertCapabilityAssetIdentity(absolutePath, root, descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function capabilityAssetFormatRegions(text, relatedDomains = false) {
  const headings = relatedDomains
    ? ["# Related capability domains"]
    : ["## Full-pull section titles (hard)\n", "## Capability rows\n"];
  return headings
    .map((heading) => {
      const start = text.indexOf(heading);
      requireThat(start >= 0, "Missing capability table: " + heading.trim());
      requireThat(
        text.indexOf(heading, start + 1) < 0,
        "Duplicate capability table: " + heading.trim(),
      );
      const bodyStart = start + heading.length;
      const rest = text.slice(bodyStart);
      const cut = rest.search(/\n## /);
      const body = cut < 0 ? rest : rest.slice(0, cut);
      let tableStart = -1;
      let tableEnd = -1;
      let offset = 0;
      for (const line of body.split("\n")) {
        if (!line.trim()) {
          if (tableStart >= 0) break;
        } else if (isMarkdownTableLine(line)) {
          if (tableStart < 0) tableStart = bodyStart + offset;
          tableEnd = bodyStart + offset + line.length;
        } else if (tableStart >= 0) {
          break;
        }
        offset += line.length + 1;
      }
      requireThat(
        tableStart >= 0 && tableEnd > tableStart,
        "Missing capability markdown table: " + heading.trim(),
      );
      return { start: tableStart, end: tableEnd, text: text.slice(tableStart, tableEnd) };
    })
    .sort((left, right) => left.start - right.start);
}

export function validateCapabilityAssetRegions(beforeList, afterList, beforeRelated, afterRelated) {
  requireThat(
    capabilityListLockedShell(beforeList) === capabilityListLockedShell(afterList),
    "Capability list may only change entry count, snapshot, or markdown tables",
  );
  requireThat(
    relatedDomainsLockedShell(beforeRelated) === relatedDomainsLockedShell(afterRelated),
    "Related domains may only change the prefer table",
  );
}

// Routing exceptions: the command reference lives elsewhere, but the capability domain is fixed.
const CAPABILITY_DOMAIN_ROUTES = [
  { command: "bl search", domain: "bailian-web-search" },
  { command: "bl finetune opd", domain: "bailian-opd" },
];

function addCapabilityCommandsFromReference(text, commands, skill) {
  const record = (path) => {
    const command = "bl " + path.trim();
    if (!commands.has(command)) commands.set(command, new Set());
    commands.get(command).add(skill);
  };
  for (const match of text.matchAll(/^### `bl ([^`]+)`/gm)) record(match[1]);
  for (const match of text.matchAll(/^## bl ([^\n]+)$/gm)) record(match[1]);
  for (const match of text.matchAll(/^\| `bl ([^`]+)` \|/gm)) record(match[1]);
}

// Maps each referenced `bl` command to the skills whose command references list it.
export function loadCapabilityCommandIndex(root = ".") {
  const commands = new Map();
  for (const skill of CAPABILITY_DOMAIN_SKILLS) {
    const directory = join(root, "skills", skill, "references", "commands");
    if (!existsSync(directory)) continue;
    for (const file of readdirSync(directory)) {
      if (!file.endsWith(".md")) continue;
      addCapabilityCommandsFromReference(
        readFileSync(join(directory, file), "utf8"),
        commands,
        skill,
      );
    }
  }
  return commands;
}

function capabilityDomainOwners(command, commands) {
  const route = CAPABILITY_DOMAIN_ROUTES.find(
    ({ command: prefix }) => command === prefix || command.startsWith(prefix + " "),
  );
  if (route) return new Set([route.domain]);
  return commands.get(command);
}

function isEntryPlaceholder(token) {
  return /^<[^<>\s]+>$/.test(token) || /^\[[^[\]\s]+]$/.test(token);
}

function isEntryFlagValue(token) {
  return isEntryPlaceholder(token) || /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(token);
}

// Extract `bl <path>` from a single-command entry; flags/placeholders are structural only.
function capabilityEntryCommand(entry) {
  const trimmed = entry.trim();
  if (!trimmed.startsWith("bl ") || trimmed.includes("…")) return null;
  if (/[;；&`$()|\\\n\r]/.test(trimmed)) return null;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens[0] !== "bl") return null;
  const path = [];
  let index = 1;
  for (; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "bl") return null;
    if (token.startsWith("--") || token.startsWith("<") || token.startsWith("[")) break;
    if (!/^[a-z][a-z0-9-]*$/.test(token)) return null;
    path.push(token);
  }
  if (!path.length) return null;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === "bl") return null;
    if (/^--[a-z0-9-]+$/.test(token)) {
      index += 1;
      if (index >= tokens.length) break;
      const value = tokens[index];
      if (/^--[a-z0-9-]+$/.test(value)) continue;
      if (!isEntryFlagValue(value)) return null;
      index += 1;
      continue;
    }
    if (isEntryPlaceholder(token)) {
      index += 1;
      continue;
    }
    return null;
  }
  return "bl " + path.join(" ");
}

function requireTableHeader(row, expected, label) {
  requireThat(row.length === expected.length, "Unexpected " + label + " columns");
  for (let index = 0; index < expected.length; index++)
    requireThat(row[index] === expected[index], "Unexpected " + label + " columns");
}

function validateFullPullTitles(capabilityList, rowDomains) {
  requireThat(
    capabilityList.includes("## Full-pull section titles (hard)\n"),
    "Missing full-pull section titles",
  );
  const titles = markdownTable(capabilityList, "## Full-pull section titles (hard)\n");
  requireThat(titles.length >= 3, "Full-pull titles must contain data rows");
  requireTableHeader(titles[0], ["能力域", "展示名（固定）"], "full-pull title");
  requireThat(
    titles[1].length === 2 && titles[1].every((cell) => /^:?-{3,}:?$/.test(cell)),
    "Invalid full-pull title table separator",
  );
  const domains = new Set();
  for (const cells of titles.slice(2)) {
    requireThat(cells.length === 2, "Full-pull title rows must have two columns");
    const [domain, title] = cells;
    requireThat(/^bailian-[a-z0-9-]+$/.test(domain), "Invalid full-pull domain: " + domain);
    requireThat(Boolean(title), "Empty full-pull display name: " + domain);
    requireThat(!domains.has(domain), "Duplicate full-pull domain: " + domain);
    requireThat(CAPABILITY_DOMAIN_SKILLS.has(domain), "Unknown full-pull domain skill: " + domain);
    domains.add(domain);
  }
  for (const domain of rowDomains)
    requireThat(domains.has(domain), "Missing full-pull title for " + domain);
}

export function validateCapabilityAssets(capabilityList, relatedDomains, options = {}) {
  const commands = options.commands;
  const rows = markdownTable(capabilityList, "## Capability rows\n");
  requireThat(rows.length >= 3, "Capability list must contain data rows");
  requireTableHeader(
    rows[0],
    ["id", "name (zh)", "能力域", "purpose (zh)", "entry", "changelog"],
    "capability list",
  );
  requireThat(
    rows[1].length === 6 && rows[1].every((cell) => /^:?-{3,}:?$/.test(cell)),
    "Invalid capability list table separator",
  );
  const ids = new Set();
  const rowDomains = new Set();
  for (const cells of rows.slice(2)) {
    requireThat(cells.length === 6, "Capability rows must have six columns");
    const [id, name, domain, purpose, entry, changelog] = cells;
    requireThat(/^[a-z][a-z0-9-]*$/.test(id), "Invalid capability id: " + id);
    requireThat(!ids.has(id), "Duplicate capability id: " + id);
    requireThat(name && purpose && entry && changelog, "Incomplete capability row: " + id);
    const domainMatch = /^\[(bailian-[a-z0-9-]+)\]\(\.\.\/\.\.\/\.\.\/\1\/SKILL\.md\)$/.exec(
      domain,
    );
    requireThat(domainMatch, "Invalid capability domain link: " + id);
    requireThat(
      CAPABILITY_DOMAIN_SKILLS.has(domainMatch[1]),
      "Unknown capability domain skill: " + id,
    );
    const command = capabilityEntryCommand(entry);
    requireThat(command, "Invalid capability entry: " + id);
    if (commands) {
      requireThat(
        commands.has(command),
        "Unknown capability entry command: " + id + " (" + command + ")",
      );
      if (commands instanceof Map) {
        const owners = capabilityDomainOwners(command, commands);
        requireThat(
          owners?.size === 1,
          "Ambiguous capability entry command: " +
            id +
            " (" +
            command +
            " belongs to " +
            [...(owners ?? [])].join(", ") +
            ")",
        );
        requireThat(
          owners.has(domainMatch[1]),
          "Capability domain does not own entry command: " +
            id +
            " (" +
            command +
            " belongs to " +
            [...(owners ?? [])].join(", ") +
            ", got " +
            domainMatch[1] +
            ")",
        );
      }
    }
    ids.add(id);
    rowDomains.add(domainMatch[1]);
  }
  const declaredCount = /^(Capability list[^\n]*\()(\d+)( entries\))/m.exec(capabilityList);
  requireThat(declaredCount, "Capability list must declare (N entries)");
  requireThat(Number(declaredCount[2]) === ids.size, "Capability entry count does not match rows");
  validateFullPullTitles(capabilityList, rowDomains);

  const related = markdownTable(relatedDomains, "# Related capability domains");
  requireThat(related.length >= 3, "Related domains table must contain data rows");
  requireTableHeader(
    related[0],
    ["domain skill", "prefer (ordered list `id`s)", "notes"],
    "related domains",
  );
  requireThat(
    related[1].length === 3 && related[1].every((cell) => /^:?-{3,}:?$/.test(cell)),
    "Invalid related domains table separator",
  );
  const domains = new Set();
  for (const cells of related.slice(2)) {
    requireThat(cells.length === 3, "Related domain rows must have three columns");
    const [domain, prefer] = cells;
    requireThat(/^bailian-[a-z0-9-]+$/.test(domain), "Invalid related domain: " + domain);
    requireThat(!domains.has(domain), "Duplicate related domain skill: " + domain);
    requireThat(CAPABILITY_DOMAIN_SKILLS.has(domain), "Unknown related domain skill: " + domain);
    domains.add(domain);
    for (const id of prefer.split(",").map((value) => value.trim())) {
      requireThat(ids.has(id), "Unknown related capability id: " + id);
    }
  }
}

export async function readCapabilityAsset(api, path, ref) {
  try {
    return await content(api, path, ref);
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

export function validateSkillVersion(before, after, version) {
  const end = before.indexOf("\n---\n", 4);
  requireThat(before.startsWith("---\n") && end > 0, "Invalid skill frontmatter");
  const header = before.slice(0, end);
  const field = /^( *version: *")[^"\n]+(" *)$/gm;
  requireThat([...header.matchAll(field)].length === 1, "Expected one skill version field");
  requireThat(
    after ===
      header.replace(field, (_, prefix, suffix) => prefix + version + suffix) + before.slice(end),
    "Only the generated skill version may change",
  );
}
export function validatePaths(files, live = false) {
  const required = live
    ? [...REQUIRED_FILES, ...SKILL_MANIFESTS, ...CAPABILITY_ASSETS]
    : REQUIRED_FILES;
  requireThat(files.length > 0, "Empty release diff");
  for (const { filename, status } of files) {
    requireThat(
      required.includes(filename) && status === "modified",
      "Unexpected release file: " + filename,
    );
  }
}

export { compareVersions, validateReleaseDecision } from "./release-policy.mjs";

export function validateManifest(before, after, version) {
  const { version: _beforeVersion, ...previous } = before;
  const { version: nextVersion, ...next } = after;
  requireThat(
    nextVersion === version && isDeepStrictEqual(previous, next),
    "A release may only update the matched package version",
  );
}

export function validateChangelog(before, after, version) {
  const heading = /^## \[([0-9.]+)\] - (\d{4}-\d{2}-\d{2})[ \t]*$/m.exec(after);
  requireThat(heading?.[1] === version, "Changelog must start with the release version and date");
  const firstOldHeading = before.search(/^## /m);
  const nextHeading = after.indexOf("\n## ", heading.index);
  requireThat(
    firstOldHeading >= 0 &&
      nextHeading >= 0 &&
      before.slice(firstOldHeading).trimEnd() === after.slice(nextHeading + 1).trimEnd() &&
      before.slice(0, firstOldHeading) === after.slice(0, heading.index),
    "Previous changelog content must be preserved",
  );
  requireThat(
    after.slice(heading.index + heading[0].length, nextHeading).trim(),
    "Release changelog is empty",
  );
  return heading[2];
}

// main may already contain one unpublished draft. Only that leading block is replaceable.
export function substantiveChangelog(before, after) {
  const normalized = (text) =>
    text
      .replace(/^(## \[[0-9.]+\] - )\d{4}-\d{2}-\d{2}/m, "$1")
      .trim()
      .replace(/\s+/g, " ");
  return normalized(before) !== normalized(after);
}

export function candidateChangelog(
  published,
  before,
  after,
  version,
  publishedVersion,
  policy = "legacy",
) {
  const top = (text) => /^## \[([^\]]+)\] - /m.exec(text)?.[1];
  requireThat(top(published) === publishedVersion, "Published changelog/tag disagree");
  if (before !== published) {
    compareVersions(publishedVersion, top(before), top(before) === version ? policy : "legacy");
    validateChangelog(published, before, top(before));
  }
  return validateChangelog(published, after, version);
}

export function approved(reviews, reviewers, sha) {
  const latest = new Map();
  for (const review of [...reviews].sort((left, right) => left.id - right.id)) {
    const user = review.user?.login?.toLowerCase();
    if (reviewers.has(user) && review.user.type === "User" && REVIEW_STATES.has(review.state)) {
      latest.set(user, review);
    }
  }
  return (
    [...latest.values()].some(
      (review) => review.state === "APPROVED" && review.commit_id === sha,
    ) &&
    ![...latest.values()].some(
      (review) => review.state === "CHANGES_REQUESTED" && review.commit_id === sha,
    )
  );
}

const mainRef = "/git/ref/heads/main";
const pulls = "/pulls?base=main";
const readPull = (api, number) => api.get("/pulls/" + validNumber(number));
const currentMain = async (api) => validSha((await api.get(mainRef)).object.sha);
const candidates = async (api, config, state) =>
  (await api.list(pulls + "&state=" + state)).filter((pr) => candidate(pr, config));

async function previousRequest(api, config, kind, key) {
  return (await candidates(api, config, "all")).find((pr) => {
    const metadata = parseReleaseBranch(pr.head.ref);
    return metadata.kind === kind && metadata.key === key;
  });
}

async function activePull(api, config) {
  const open = await candidates(api, config, "open");
  requireThat(open.length <= 1, "Multiple stable Release PRs are open");
  return open[0];
}

// Both recovery and duplicate suppression must recognize the same exact PR and merge SHA.
export function matchesDeliveryTitle(title, number, sha) {
  return (
    title === "发布正式版 · PR #" + number + " · " + sha ||
    title === "Agent release live PR #" + number + " at " + sha
  );
}

async function workflowRuns(api, file, title, event = "workflow_dispatch", since) {
  // A deleted workflow's own runs endpoint can return 404. Do not treat that as
  // an empty history: match retired runs by ID in the repository-wide listing.
  const titles = Array.isArray(title) ? title : [title];
  const retired = NUMBER.test(file);
  const path = retired ? "/actions/runs" : "/actions/workflows/" + file + "/runs";
  const query = new URLSearchParams({ event, branch: "main" });
  if (since) query.set("created", ">=" + since);
  const runs = await api.list(path + "?" + query, "workflow_runs");
  if (retired)
    requireThat(
      runs.length < 1000 && runs.every((run) => Number.isSafeInteger(run.workflow_id)),
      "Incomplete historical workflow listing",
    );
  return runs.filter(
    (run) =>
      (!retired || run.workflow_id === Number(file)) &&
      titles.includes(run.display_title) &&
      run.head_branch === "main",
  );
}

async function restartRequested(api, pr) {
  const comments = await api.list("/issues/" + pr.number + "/comments");
  return comments.some(
    (comment) => comment.user?.login === ACTIONS_BOT && comment.body.startsWith(RESTART_MARKER),
  );
}

async function requestRestart(api, config, pr, previousBase, nextBase) {
  if (!(await restartRequested(api, pr))) {
    await api.write("/issues/" + pr.number + "/comments", "POST", {
      body:
        RESTART_MARKER +
        "\n\nmain 已从 " +
        previousBase +
        " 更新到 " +
        nextBase +
        "。此候选已过期，Bot 将基于最新 main 重新创建发布 PR。",
    });
  }
  await api.write("/pulls/" + pr.number, "PATCH", { state: "closed" });
  const closed = await readPull(api, pr.number);
  requireThat(
    closed.state === "closed" && !closed.merged && candidate(closed, config),
    "Candidate merged or changed during retirement",
  );
  return restart(api, config, closed);
}

async function restart(api, config, pr, manualRetry = false) {
  if (await previousRequest(api, config, "r", String(pr.number))) return "restart-already-replaced";
  const [runs, oldRestarts, legacyRuns] = await Promise.all([
    workflowRuns(
      api,
      "publish.yml",
      "重建稳定版发布 PR（替代 #" + pr.number + "）",
      "repository_dispatch",
    ),
    workflowRuns(
      api,
      OLD_START,
      "重建稳定版发布 PR（替代 #" + pr.number + "）",
      "repository_dispatch",
      pr.created_at,
    ),
    workflowRuns(
      api,
      OLD_START,
      "Prepare stable release [replace #" + pr.number + "]",
      "workflow_dispatch",
      pr.created_at,
    ),
  ]);
  const restarts = [...runs, ...oldRestarts].filter((run) => run.actor?.login === ACTIONS_BOT);
  const receipts = [...restarts, ...legacyRuns];
  if (receipts.some((run) => !run.conclusion)) return "restart-already-dispatched";
  if (receipts.length) {
    // A successor may have appeared since the first lookup, including one already closed.
    if (await previousRequest(api, config, "r", String(pr.number)))
      return "restart-already-replaced";
    const latest = receipts.reduce((a, b) => (a.id > b.id ? a : b));
    const path = "/actions/runs/" + validNumber(latest.id);
    const run = await api.get(path);
    if (run.status !== "completed") return "restart-already-dispatched";
    // Deliberate Start after a terminal failure/cancellation needs a fresh plan
    // on current main. Scheduled recovery remains bounded to one failed-job rerun.
    if (
      manualRetry &&
      restarts.includes(latest) &&
      ["failure", "cancelled"].includes(run.conclusion)
    ) {
      return dispatchRestart(api, pr);
    }
    requireThat(
      restarts.includes(latest) && run.conclusion === "failure" && run.run_attempt === 1,
      "Replacement Start run " +
        latest.id +
        " ended with " +
        run.conclusion +
        " without a replacement PR. Inspect the original run before retrying.",
    );
    try {
      await api.write(path + "/rerun-failed-jobs", "POST");
    } catch (error) {
      // Another request may have queued a rerun before this POST was acknowledged.
      const fresh = await api.get(path);
      if (fresh.status !== "completed" || fresh.run_attempt > run.run_attempt)
        return "restart-already-dispatched";
      throw error;
    }
    return "restart-rerun-requested";
  }
  return dispatchRestart(api, pr);
}

async function dispatchRestart(api, pr) {
  await api.write("/dispatches", "POST", {
    event_type: "agent-release-test-restart",
    client_payload: { supersedes: String(pr.number) },
  });
  return "restart-dispatched";
}

async function latestClosed(api, config) {
  return candidates(api, config, "closed&sort=created&direction=desc");
}

async function content(api, filename, ref) {
  const body = await api.get("/contents/" + filename + "?ref=" + validSha(ref));
  requireThat(body.encoding === "base64", "Cannot read release file: " + filename);
  return Buffer.from(body.content, "base64").toString("utf8");
}

async function releaseVersion(api, sha) {
  const versions = await Promise.all(
    MANIFESTS.map(async (file) => JSON.parse(await content(api, file, sha)).version),
  );
  requireThat(
    VERSION.test(versions[0]) && versions.every((version) => version === versions[0]),
    "Release package versions disagree",
  );
  return versions[0];
}

async function passingCI(api, config, pr, head) {
  const query = new URLSearchParams({
    head_sha: head,
    branch: pr.head.ref,
    event: "pull_request",
    per_page: "50",
  });
  const { workflow_runs: ci } = await api.get("/actions/workflows/ci.yml/runs?" + query);
  const latest = ci.find(
    (run) =>
      run.event === "pull_request" &&
      run.head_sha === head &&
      run.head_branch === pr.head.ref &&
      run.head_repository?.full_name === config.repository,
  );
  return latest?.conclusion === "success";
}

const GATE_CHECK_NAME = "Stable release Gate";

const CANDIDATE_CHECK = "Stable release candidate";

function gateRecordId(number, base, decision) {
  const id = "stable-release:" + validNumber(number) + ":" + validSha(base);
  // Keep legacy IDs unchanged. New ones bind the initiator and, for majors,
  // the exact review and clearance reference used at merge time.
  return decision
    ? id + ":" + createHash("sha256").update(JSON.stringify(decision)).digest("hex")
    : id;
}

function candidateId(pr, base, policy, version) {
  return ["stable-candidate", validNumber(pr.number), validSha(base), policy, version].join(":");
}

async function releaseDecision(api, config, pr, start, version) {
  const reviews = await api.list("/pulls/" + pr.number + "/reviews");
  if (start?.policy) return policyDecision(start, config, pr, version, reviews);
  return approved(reviews, config.reviewers, pr.head.sha) ? undefined : null;
}

async function requireIssuedHead(api, config, pr, start, version) {
  if (!start?.policy) return;
  const metadata = candidate(pr, config);
  requireThat(
    metadata &&
      (await hasGateRecord(
        api,
        config,
        pr.head.sha,
        candidateId(pr, metadata.base, start.policy, version),
        CANDIDATE_CHECK,
      )),
    "Release candidate changed or was not issued by the release App",
  );
}

function isGateRecord(check, config, head, externalId, name = GATE_CHECK_NAME) {
  return (
    check.app?.slug === config.bot.toLowerCase().replace(/\[bot\]$/, "") &&
    check.name === name &&
    check.head_sha === head &&
    check.external_id === externalId &&
    check.status === "completed" &&
    check.conclusion === "success"
  );
}

async function hasGateRecord(api, config, head, externalId, name = GATE_CHECK_NAME) {
  const query = new URLSearchParams({ check_name: name, filter: "all" });
  const checks = await api.list("/commits/" + head + "/check-runs?" + query, "check_runs");
  return checks.some((check) => isGateRecord(check, config, head, externalId, name));
}

export async function verifyMerge(api, config, number, sha, expectedVersion) {
  return (await verifyRelease(api, config, number, sha, expectedVersion)).version;
}

export async function verifyRelease(api, config, number, sha, expectedVersion) {
  const pr = await readPull(api, number);
  const metadata = candidate(pr, config);
  requireThat(
    metadata &&
      pr.merged &&
      pr.merged_by?.login === ACTIONS_BOT &&
      pr.merge_commit_sha === validSha(sha),
    "Publish requires a Release PR merged by the Gate",
  );
  const comparison = await api.get("/compare/" + sha + "..." + (await currentMain(api)));
  requireThat(
    ["ahead", "identical"].includes(comparison.status),
    "Release commit is no longer on main",
  );
  const commit = await api.get("/git/commits/" + sha);
  requireThat(
    commit.parents.length === 1 && commit.parents[0].sha === metadata.base,
    "main changed before merge; this commit will not be published",
  );
  const head = validSha(pr.head.sha);
  const reviewedCommit = await api.get("/git/commits/" + head);
  requireThat(
    validSha(commit.tree?.sha) === validSha(reviewedCommit.tree?.sha),
    "Merged tree differs from the reviewed release head",
  );
  requireThat(await passingCI(api, config, pr, head), "Release head has no passing CI");
  const version = await releaseVersion(api, sha);
  const start = await config.resolveStart?.(pr.number);
  await requireIssuedHead(api, config, pr, start, version);
  const decision = await releaseDecision(api, config, pr, start, version);
  requireThat(decision !== null, "Release head lacks current approval");
  if (decision) {
    const trailer = reviewedCommit.message?.trimEnd().split("\n").at(-1);
    const match = /^Published-stable: (\d+\.\d+\.\d+) ([a-f0-9]{40})$/.exec(trailer ?? "");
    requireThat(match, "Missing published baseline on issued release commit");
    compareVersions(match[1], version, start.policy);
    decision.previous = match[1];
    decision.published = match[2];
  }
  requireThat(
    await hasGateRecord(api, config, head, gateRecordId(pr.number, metadata.base, decision)),
    "Release head lacks the release App Gate record",
  );
  requireThat(
    !expectedVersion || expectedVersion === version,
    "Publish version does not match the merge commit",
  );
  let tag = await api.get("/git/ref/tags/v" + version).catch((error) => {
    if (error.status === 404) return null;
    throw error;
  });
  if (tag) {
    let object = tag.object;
    while (object.type === "tag")
      object = (await api.get("/git/tags/" + validSha(object.sha))).object;
    requireThat(
      object.type === "commit" && object.sha === sha,
      "Release tag belongs to a different commit",
    );
  }
  return { version, decision };
}

export async function originalStart(api, config, number) {
  const seen = new Set();
  while (!seen.has(String(number)) && seen.size < 100) {
    seen.add(String(number));
    const pr = await readPull(api, number);
    const meta = candidate(pr, config);
    requireThat(meta, "Not a release App candidate");
    if (meta.kind === "r") {
      const old = await readPull(api, meta.key);
      requireThat(
        old.state === "closed" && !old.merged && (await restartRequested(api, old)),
        "Replacement must inherit a closed stale candidate",
      );
      number = meta.key;
      continue;
    }
    const run = await api.get("/actions/runs/" + validNumber(meta.key));
    requireThat(
      run.id === Number(meta.key) &&
        run.repository?.full_name === config.repository &&
        (run.path === ".github/workflows/agent-release-start.yml" ||
          run.path === ".github/workflows/publish.yml") &&
        run.head_branch === "main" &&
        run.event === "workflow_dispatch" &&
        run.conclusion === "success",
      "Untrusted original Start",
    );
    if (run.path === ".github/workflows/publish.yml") {
      const policy = startPolicy(run);
      if (policy) return { id: run.id, mode: "live", ...policy };
      // Only historical lookups accept the former title. New starts must match the current workflow.
      requireThat(
        run.display_title === LEGACY_TITLE || run.display_title === "Publish stable (Agent)",
        "Not a stable Publish request",
      );
      return { id: run.id, mode: "live" };
    }
    for (const mode of ["test", "live"])
      if (run.display_title === "Agent release " + mode + " (stable)") return { id: run.id, mode };
    throw new Error("Unknown original Start mode");
  }
  throw new Error("Invalid replacement lineage");
}

export async function originalTestStart(api, config, number) {
  const start = await originalStart(api, config, number);
  requireThat(start.mode === "test", "Original Start did not select test");
  return start.id;
}
// An operator repair completes a separate run; the original producer
// remains failed. Only a final protected ledger record for its exact attempt counts.
export function repairedCompletion(state, number, source, runs) {
  if (
    !state?.done ||
    state.id?.mode !== "stable" ||
    !state.github ||
    !state.oss?.complete ||
    state.id.source !== source ||
    state.approval?.pr !== Number(number)
  )
    return false;
  return runs.some(
    (run) =>
      run.id === state.approval.runId &&
      run.run_attempt === state.approval.attempt &&
      run.run_number === state.id.generation &&
      run.head_sha === source &&
      run.status === "completed" &&
      ["failure", "cancelled", "timed_out"].includes(run.conclusion),
  );
}

// Preserve evidence from the old multi-job workflow as well as the new one.
// Only the build itself may have failed, before uploading or reserving anything.
function requireFailedBuildEvidence(jobs, run, source) {
  const delivery = jobs.find((job) => job.name === "正式版交付与补发");
  if (delivery) {
    requireThat(
      new Set(jobs.map((job) => job.name)).size === jobs.length,
      "Duplicate delivery job",
    );
    for (const job of jobs) {
      requireThat(
        job.run_id === run.id &&
          job.run_attempt === 1 &&
          job.head_sha === source &&
          job.status === "completed" &&
          job.conclusion === (job === delivery ? "failure" : "skipped"),
        "Unexpected delivery history",
      );
    }
    const steps = delivery.steps ?? [];
    const evidence = [
      ["检查正式版发布条件并区分补发请求", "success"],
      ["核实原始请求、合并提交与发布授权或待补发记录", "success"],
      ["构建固定版本的发布产物", "failure"],
      ...[
        "保存正式版补发产物",
        "确认本次交付范围",
        "记录发布产物和来源",
        "锁定本次发布及原始产物",
        "上传 GitHub 发布文件",
        "记录 GitHub 文件上传结果",
        "登记 OSS 上传任务",
        "上传 OSS 文件",
        "记录 OSS 上传结果",
        "公开 GitHub Release",
        "确认待发布的 npm 包",
        "准备 npm 发布工具",
        "按依赖顺序发布 npm 包",
        "记录 npm 发布结果",
        "更新 CDN 默认下载版本",
        "Confirm automatic delivery",
      ].map((name) => [name, "skipped"]),
    ];
    let previous = -1;
    for (const [name, conclusion] of evidence) {
      const index = steps.findIndex((step) => step.name === name);
      requireThat(
        index > previous &&
          steps[index].conclusion === conclusion &&
          steps.filter((step) => step.name === name).length === 1,
        "Missing or invalid delivery step: " + name,
      );
      previous = index;
    }
    requireThat(
      steps
        .slice(steps.findIndex((step) => step.name === "构建固定版本的发布产物") + 1)
        .every((step) => step.conclusion === "skipped" || /^(Post |Complete job$)/.test(step.name)),
      "Unexpected activity after build failure",
    );
    return;
  }
  const expected = new Map([
    ["核对发布或补发请求", "success"],
    ["构建并保存正式版产物", "failure"],
    ["确认本次交付范围", "failure"],
    ["锁定本次发布及原始产物", "skipped"],
    ["上传 GitHub 发布文件", "skipped"],
    ["记录 GitHub 文件上传结果", "skipped"],
    ["登记 OSS 上传任务", "skipped"],
    ["上传 OSS 文件", "skipped"],
    ["记录 OSS 上传结果", "skipped"],
    ["公开 GitHub Release", "skipped"],
    ["确认待发布的 npm 包", "skipped"],
    ["按依赖顺序发布 npm 包", "skipped"],
    ["记录 npm 发布结果", "skipped"],
    ["更新 CDN 默认下载版本", "skipped"],
    ["确认正式版发布完成", "skipped"],
    ["核实人工补齐的 OSS 文件", "skipped"],
  ]);
  requireThat(new Set(jobs.map((job) => job.name)).size === jobs.length, "Duplicate delivery job");
  for (const job of jobs) {
    requireThat(
      job.run_id === run.id &&
        job.run_attempt === 1 &&
        job.head_sha === source &&
        job.status === "completed" &&
        job.conclusion === (expected.get(job.name) ?? "skipped"),
      "Unexpected job or possible release write in previous delivery",
    );
    expected.delete(job.name);
  }
  const steps = jobs.find((job) => job.name === "构建并保存正式版产物")?.steps;
  const uploads = steps?.filter((step) => step.name.startsWith("Run actions/upload-artifact@"));
  requireThat(
    expected.size === 0 &&
      steps?.some(
        (step) => step.name === "构建固定版本的发布产物" && step.conclusion === "failure",
      ) &&
      uploads?.length === 1 &&
      uploads[0].conclusion === "skipped",
    "No evidence of a failed build before artifact upload",
  );
}

// The filename is part of the trusted identity. Retired runs are evidence only.
export function requireDeliveryWorkflow(run, historical = false) {
  const current = run.workflow_id === 289580512 && run.path === ".github/workflows/publish.yml";
  const retired =
    run.workflow_id === 449307196 && run.path === ".github/workflows/prepare-release.yml";
  requireThat(current || (historical && retired), "Unexpected stable delivery workflow");
}

async function stablePublishRuns(api, number, sha, mode = "test") {
  if (mode === "live") {
    // Retired workflow endpoints may disappear. A dispatch can land after main
    // advances, so match its intended SHA in the title before checking the actual SHA.
    validSha(sha);
    const pr = await readPull(api, number);
    const query = new URLSearchParams({ event: "repository_dispatch", branch: "main" });
    if (pr.created_at) query.set("created", ">=" + pr.created_at);
    const runs = await api.list("/actions/runs?" + query, "workflow_runs");
    requireThat(runs.length < 1000, "Incomplete delivery history");
    const matches = runs.filter(
      (run) =>
        matchesDeliveryTitle(run.display_title, number, sha) && run.actor?.login === ACTIONS_BOT,
    );
    for (const run of matches) {
      requireDeliveryWorkflow(run, true);
      requireThat(
        run.event === "repository_dispatch" && run.head_branch === "main" && run.head_sha === sha,
        "Unexpected delivery source",
      );
    }
    return matches;
  }
  const title = "Agent release test PR #" + number + " at " + sha;
  // Keep looking up pre-consolidation receipts by their immutable GitHub workflow ID.
  const [current, oldStart, prior, legacyRuns] = await Promise.all([
    workflowRuns(
      api,
      "publish.yml",
      ["记录试跑结果 · PR #" + number + " · " + sha, title],
      "repository_dispatch",
    ),
    workflowRuns(api, OLD_START, title, "repository_dispatch"),
    workflowRuns(api, "449307194", title, "repository_dispatch"),
    workflowRuns(api, "449307194", title),
  ]);
  return [
    ...[...current, ...oldStart, ...prior].filter((run) => run.actor?.login === ACTIONS_BOT),
    ...legacyRuns,
  ];
}

async function publish(api, config, number, sha) {
  requireThat(!config.preview, "Live stable publishing is disabled");
  const mode = config.resolveMode ? await config.resolveMode(number) : "test";
  requireThat(mode !== "live" || config.allowLive, "Automatic delivery is disabled");
  const runs = await stablePublishRuns(api, number, sha, mode);
  if (runs.length) {
    if (
      runs.some((run) => !run.conclusion) ||
      (await finishedStablePublish(api, runs)) ||
      (mode === "live" && repairedCompletion(config.readLedger?.(), number, sha, runs))
    )
      return "publish-already-dispatched";
    throw new Error(
      "Stable publish was dispatched but did not finish. Inspect the original run before retrying.",
    );
  }
  const version = await verifyMerge(api, config, number, sha);
  await api.write("/dispatches", "POST", {
    event_type: mode === "live" ? "agent-release-live" : "agent-release-test-receipt",
    client_payload: {
      release_pr: String(number),
      release_version: version,
      merge_sha: sha,
    },
  });
  return "publish-dispatched";
}

async function latestGateMerge(api, config) {
  for (const closed of await latestClosed(api, config)) {
    const pr = await readPull(api, closed.number);
    if (pr.merged && pr.merged_by?.login === ACTIONS_BOT) return pr;
  }
  return null;
}

export async function recoverStablePublish(api, config) {
  requireThat(!config.preview, "Live stable publishing is disabled");
  const pr = await latestGateMerge(api, config);
  return pr ? publish(api, config, pr.number, pr.merge_commit_sha) : "no-merged-release";
}

async function finishedStablePublish(api, runs) {
  for (const run of runs) {
    if (run.conclusion !== "success") continue;
    const jobs = await api.list(
      "/actions/runs/" + validNumber(run.id) + "/jobs?filter=latest",
      "jobs",
    );
    if (
      jobs.some(
        (job) =>
          job.conclusion === "success" &&
          job.steps?.some(
            (step) =>
              ["Record tested source", "Confirm automatic delivery"].includes(step.name) &&
              step.conclusion === "success",
          ),
      )
    )
      return true;
  }
  return false;
}

// Called only by the serialized Gate job. A manual refresh may retire the
// selected candidate, but cannot approve, merge or deliver a release.
export async function refreshCandidate(api, config, number, mode, manualRetry = false) {
  const pr = await readPull(api, validNumber(number));
  const meta = candidate(pr, config);
  requireThat(
    meta && (await config.resolveMode(pr.number)) === mode,
    "Candidate identity or mode changed",
  );
  requireThat(mode === "test" || (mode === "live" && config.allowLive), "Release mode disabled");
  if (pr.merged) return "already-merged";
  const main = await currentMain(api);
  requireThat(main !== meta.base, "Candidate is current");
  if (pr.state === "closed") {
    requireThat(await restartRequested(api, pr), "Closed candidate has no trusted restart marker");
    if (await previousRequest(api, config, "r", String(pr.number)))
      return "restart-already-replaced";
    const [latest] = await latestClosed(api, config);
    requireThat(
      latest?.number === pr.number && !(await activePull(api, config)),
      "Candidate has been superseded",
    );
    return restart(api, config, pr, manualRetry);
  }
  const open = await activePull(api, config);
  requireThat(
    open?.number === pr.number && open.head.sha === pr.head.sha && !pr.draft,
    "Active candidate changed",
  );
  return requestRestart(api, config, pr, meta.base, main);
}

// Only a new authorized Start may supersede a build that never reached upload.
// This is not a completion receipt: Gate, replay and repair still reject that run.
async function verifyUnadmittedBuild(api, config, previous, runs, ledger, base, policy) {
  const [run] = runs;
  const source = previous.merge_commit_sha;
  requireThat(
    runs.length === 1 &&
      run.repository?.full_name === config.repository &&
      run.actor?.type === "Bot" &&
      run.status === "completed" &&
      run.conclusion === "failure" &&
      run.run_attempt === 1 &&
      Number.isSafeInteger(run.run_number) &&
      ledger?.done === true &&
      ledger.id.generation < run.run_number &&
      ledger.id.source !== source &&
      ledger.approval?.pr !== previous.number &&
      ledger.approval?.runId !== run.id,
    "Cannot prove that the previous build failed before release reservation",
  );
  requireDeliveryWorkflow(run);
  const start = await config.resolveStart(previous.number);
  requireThat(
    start.mode === "live" && start.policy === policy && ["automatic", "major"].includes(policy),
    "A replacement must use the original release policy",
  );
  const relation = await api.get("/compare/" + source + "..." + base);
  requireThat(
    relation.status === "ahead" && relation.merge_base_commit?.sha === source,
    "Merge the build fix into main before starting a new candidate",
  );
  const path = "/actions/runs/" + validNumber(run.id);
  const jobs = await api.list(path + "/attempts/1/jobs", "jobs");
  requireFailedBuildEvidence(jobs, run, source);
  const artifacts = await api.get(path + "/artifacts");
  requireThat(
    artifacts.total_count === 0 &&
      Array.isArray(artifacts.artifacts) &&
      artifacts.artifacts.length === 0,
    "Previous delivery may have produced an artifact",
  );
  // This verifies the protected ledger, all tags/claims and releases, seven npm
  // packages and both CDN pointers. The issued head pins the original baseline.
  const baseline = await config.publication(api, base);
  const head = await api.get("/git/commits/" + validSha(previous.head.sha));
  requireThat(
    head.message?.trimEnd().split("\n").at(-1) ===
      "Published-stable: " + baseline.version + " " + baseline.sha,
    "Published baseline changed after the failed build",
  );
  log(
    "上次发布 PR #" +
      previous.number +
      " 的构建 " +
      run.id +
      " 在上传前失败，未产生发布占用。保留失败记录，从 " +
      base +
      " 重新生成候选。",
  );
}

export async function prepare(api, config, { runId, supersedes = "", mode, policy }) {
  validNumber(runId);
  const kind = supersedes ? "r" : "s";
  const key = validNumber(supersedes || runId);
  const previous = await previousRequest(api, config, kind, key);
  const open = await activePull(api, config);
  const matchesPolicy = async (number) =>
    !policy || ((await config.resolveStart(number)).policy ?? "legacy") === policy;
  if (mode && open) {
    requireThat(
      await matchesPolicy(open.number),
      "Active candidate belongs to another release policy",
    );
    requireThat(
      !open.draft && (await config.resolveMode(open.number)) === mode,
      "Active candidate is draft or belongs to another mode",
    );
    if (candidate(open, config).base !== (await currentMain(api)))
      return { refresh: validNumber(open.number) };
    return { existing: open.html_url };
  }
  if (mode && !supersedes && !open) {
    const [latest] = await latestClosed(api, config);
    if (latest) {
      const closed = await readPull(api, latest.number);
      if (
        !closed.merged &&
        (await restartRequested(api, closed)) &&
        !(await previousRequest(api, config, "r", String(closed.number)))
      ) {
        requireThat(
          (await config.resolveMode(closed.number)) === mode &&
            (await matchesPolicy(closed.number)),
          "Pending restart belongs to another mode",
        );
        return { refresh: validNumber(closed.number) };
      }
    }
  }
  if (previous) return mode ? { finished: previous.html_url } : { existing: previous.html_url };
  if (open) return { existing: open.html_url };
  if (supersedes) {
    const old = await readPull(api, supersedes);
    requireThat(
      candidate(old, config) &&
        old.state === "closed" &&
        !old.merged &&
        (await restartRequested(api, old)),
      "Automatic restart requires a stale PR closed by the release workflow",
    );
  }
  const previousMerge = config.preview ? null : await latestGateMerge(api, config);
  const base = await currentMain(api);
  if (previousMerge) {
    const previousMode = config.resolveMode
      ? await config.resolveMode(previousMerge.number)
      : "test";
    const source = previousMerge.merge_commit_sha;
    const runs = await stablePublishRuns(api, previousMerge.number, source, previousMode);
    if (!(await finishedStablePublish(api, runs))) {
      const ledger = previousMode === "live" ? config.readLedger?.() : null;
      if (!repairedCompletion(ledger, previousMerge.number, source, runs)) {
        requireThat(
          previousMode === "live" && mode === "live" && config.allowLive && ledger,
          "The previous stable release still needs to finish publishing",
        );
        await verifyUnadmittedBuild(api, config, previousMerge, runs, ledger, base, policy);
      }
    }
  }
  return {
    base,
    branch:
      (config.preview ? "release/stable-preview/" : "release/agent-test/") +
      base +
      "-" +
      kind +
      key,
  };
}

async function recordGate(proofApi, api, config, number, base, sha, decision) {
  const externalId = gateRecordId(number, base, decision);
  if (!(await hasGateRecord(api, config, sha, externalId))) {
    const record = await proofApi.write("/check-runs", "POST", {
      name: GATE_CHECK_NAME,
      head_sha: sha,
      external_id: externalId,
      status: "completed",
      conclusion: "success",
    });
    requireThat(
      isGateRecord(record, config, sha, externalId),
      "Gate record must be written by the release App",
    );
  }
}

export async function runGate(api, config, proofApi) {
  const open = await activePull(api, config);
  if (!open) {
    for (const closed of await latestClosed(api, config)) {
      const pr = await readPull(api, closed.number);
      if (!config.preview && pr.merged && pr.merged_by?.login === ACTIONS_BOT)
        return publish(api, config, pr.number, pr.merge_commit_sha);
      if (!pr.merged && (await restartRequested(api, pr))) return restart(api, config, pr);
    }
    return "no-release";
  }
  if (open.draft) return "draft";
  const start = await config.resolveStart?.(open.number);
  const live = start
    ? start.mode === "live"
    : config.resolveMode && (await config.resolveMode(open.number)) === "live";
  if (live) requireThat(config.allowLive, "Automatic delivery is disabled");

  const metadata = candidate(open, config);
  const main = await currentMain(api);
  if (main !== metadata.base) {
    await requestRestart(api, config, open, metadata.base, main);
    return "stale-restarted";
  }

  const sha = validSha(open.head.sha);
  if (!(await passingCI(api, config, open, sha))) return "waiting-for-ci";
  const version = await releaseVersion(api, sha);
  await requireIssuedHead(api, config, open, start, version);
  const decision = await releaseDecision(api, config, open, start, version);
  if (decision === null)
    return start?.policy === "major" ? "waiting-for-open-source-approval" : "waiting-for-approval";

  const { status, files, commits } = await api.get("/compare/" + main + "..." + sha);
  requireThat(
    status === "ahead" && files.length < 300,
    "Release head must descend from its recorded base",
  );
  validatePaths(files, live);
  const baseline = await config.publication(api, main);
  const baselineLine = "Published-stable: " + baseline.version + " " + baseline.sha;
  requireThat(
    commits?.[0]?.parents?.[0]?.sha === main &&
      commits[0].parents.length === 1 &&
      commits[0].commit.message.trimEnd().split("\n").at(-1) === baselineLine,
    "Published baseline changed or missing; create a fresh candidate",
  );
  compareVersions(baseline.version, version, start?.policy);
  let substantive = (await releaseVersion(api, main)) !== version;
  if (live)
    for (const path of SKILL_MANIFESTS) {
      const before = await content(api, path, main),
        after = await content(api, path, sha);
      validateSkillVersion(before, after, version);
      if (before !== after) substantive = true;
    }
  let capabilityAssetsPresent = false;
  let beforeList = null;
  let beforeRelated = null;
  if (live) {
    beforeList = await readCapabilityAsset(api, CAPABILITY_LIST, main);
    beforeRelated = await readCapabilityAsset(api, RELATED_DOMAINS, main);
    if ((beforeList == null) !== (beforeRelated == null))
      requireThat(false, "Capability list and related domains must be added together");
    capabilityAssetsPresent = beforeList != null;
  }
  if (capabilityAssetsPresent) {
    const afterList = await content(api, CAPABILITY_LIST, sha);
    const afterRelated = await content(api, RELATED_DOMAINS, sha);
    if (beforeList !== afterList || beforeRelated !== afterRelated) {
      validateCapabilityAssetRegions(beforeList, afterList, beforeRelated, afterRelated);
      substantive = true;
    }
    // Command-path checks stay in prepare (local reference index); Gate rechecks structure always.
    validateCapabilityAssets(afterList, afterRelated);
  }
  const expectedDate = await Promise.all(
    CHANGELOGS.map(async (name) => {
      const before = await content(api, name, main),
        after = await content(api, name, sha);
      if (substantiveChangelog(before, after)) substantive = true;
      return candidateChangelog(
        await content(api, name, baseline.sha),
        before,
        after,
        version,
        baseline.version,
        start?.policy,
      );
    }),
  );
  requireThat(substantive, "No substantive release changes");
  requireThat(new Set(expectedDate).size === 1, "Changelog dates disagree");
  for (const file of MANIFESTS) {
    validateManifest(
      JSON.parse(await content(api, file, main)),
      JSON.parse(await content(api, file, sha)),
      version,
    );
  }
  const fresh = await readPull(api, open.number);
  if (
    fresh.state !== "open" ||
    fresh.draft ||
    fresh.head.sha !== sha ||
    !candidate(fresh, config) ||
    fresh.head.ref !== open.head.ref ||
    !isDeepStrictEqual(decision, await releaseDecision(api, config, fresh, start, version))
  ) {
    return "candidate-changed";
  }
  const finalMain = await currentMain(api);
  if (finalMain !== main) {
    await requestRestart(api, config, fresh, main, finalMain);
    return "stale-restarted";
  }
  if (live && !start?.policy) {
    const reviews = await api.list("/pulls/" + open.number + "/reviews");
    const qualified = reviews.some(
      (review) =>
        config.reviewerIds.includes(review.user?.id) &&
        review.user.id !== open.user.id &&
        config.reviewers.has(review.user.login.toLowerCase()) &&
        approved(reviews, new Set([review.user.login.toLowerCase()]), sha),
    );
    requireThat(qualified, "Live merge requires approval by a configured independent reviewer ID");
  }
  const rules = await api.get("/rules/branches/main");
  requireThat(
    rules.some(
      (rule) =>
        rule.type === "required_status_checks" &&
        rule.parameters.strict_required_status_checks_policy &&
        rule.parameters.required_status_checks.some(
          (check) => check.context === "lint + typecheck + test",
        ),
    ),
    "Enable the required CI check with the up-to-date branch policy before automatic merging",
  );
  const boundDecision = decision && {
    ...decision,
    previous: baseline.version,
    published: baseline.sha,
  };
  await recordGate(proofApi, api, config, open.number, main, sha, boundDecision);
  if (!isDeepStrictEqual(decision, await releaseDecision(api, config, fresh, start, version)))
    return "candidate-changed";
  const mergeBase = await currentMain(api);
  if (mergeBase !== main) {
    await requestRestart(api, config, fresh, main, mergeBase);
    return "stale-restarted";
  }
  requireThat(
    isDeepStrictEqual(baseline, await config.publication(api, main)),
    "Published baseline changed before merge",
  );
  const result = await api.write("/pulls/" + open.number + "/merge", "PUT", {
    sha,
    merge_method: "squash",
  });
  requireThat(result.merged, "GitHub did not merge the Release PR");
  return publish(api, config, open.number, validSha(result.sha));
}

export async function openPreparedRelease(
  api,
  config,
  { branch, base, version, supersedes, body, head },
) {
  const metadata = parseReleaseBranch(branch);
  requireThat(
    metadata?.base === validSha(base) &&
      metadata.preview === Boolean(config.preview) &&
      VERSION.test(version) &&
      (supersedes
        ? metadata.kind === "r" && metadata.key === validNumber(supersedes)
        : metadata.kind === "s"),
    "Invalid prepared release metadata",
  );
  const previous = await previousRequest(api, config, metadata.kind, metadata.key);
  const issue = async (pr) => {
    if (!["automatic", "major"].includes(config.policy)) return pr.html_url;
    requireThat(
      candidate(pr, config) &&
        pr.state === "open" &&
        pr.head.ref === branch &&
        pr.head.sha === validSha(head),
      "Release candidate is not the exact generated commit",
    );
    const externalId = candidateId(pr, base, config.policy, version);
    if (!(await hasGateRecord(api, config, head, externalId, CANDIDATE_CHECK))) {
      const check = await api.write("/check-runs", "POST", {
        name: CANDIDATE_CHECK,
        head_sha: head,
        external_id: externalId,
        status: "completed",
        conclusion: "success",
      });
      requireThat(
        isGateRecord(check, config, head, externalId, CANDIDATE_CHECK),
        "Invalid release App candidate record",
      );
    }
    return pr.html_url;
  };
  if (previous) return issue(previous);
  const existing = await activePull(api, config);
  if (existing) return existing.html_url;
  requireThat(
    (await currentMain(api)) === base,
    "main advanced during generation; restart from its latest commit",
  );
  const notice =
    config.policy === "major"
      ? "> **大版本，等待开源审批**。完成开源流程后，由授权负责人在当前提交上选择 Approve，正文只填一行 `开源审批已通过 v" +
        version +
        " <公开确认编号>`，替换尖括号及其中内容。不要填写内部链接或敏感信息。提交变化后需重新确认。\n\n"
      : config.policy === "automatic"
        ? "> **自动发布**。同一提交通过 CI 和发布校验后自动合并并交付，无需人工审批。\n\n"
        : "";
  const pr = await api.write("/pulls", "POST", {
    title:
      (config.policy === "major"
        ? "[大版本 · 需开源审批] "
        : config.policy === "automatic"
          ? "[自动发布] "
          : config.liveStart
            ? "[Agent 正式发布] "
            : "[Agent 发布测试] ") +
      "Release v" +
      version,
    head: branch,
    base: "main",
    body:
      notice +
      (config.preview
        ? "> 此 PR 用于发布预演，请勿手动合并。通过 CI 和审批后，流程会生成只读发布计划。\n\n"
        : "") +
      (supersedes ? "替代已关闭的 Release PR #" + validNumber(supersedes) + "。\n\n" : "") +
      (config.policy === "major" || config.policy === "automatic"
        ? body.replace(/^RELEASE_DECISION: (major|minor|patch)\r?\n/, "").trimStart()
        : body),
  });
  requireThat(candidate(pr, config), "Release PR was not created by the configured GitHub App");
  return issue(pr);
}

export async function requestReleaseReview(api, config, { runId, supersedes = "" }) {
  const previous = await previousRequest(
    api,
    config,
    supersedes ? "r" : "s",
    validNumber(supersedes || runId),
  );
  const selected = previous;
  if (!selected) return null;

  const pr = await readPull(api, selected.number);
  const metadata = candidate(pr, config);
  if (!metadata || pr.state !== "open" || pr.draft || metadata.base !== (await currentMain(api)))
    return null;

  const number = validNumber(pr.number);
  const endpoint = "/pulls/" + number;
  const [events, reviews] = await Promise.all([
    api.list("/issues/" + number + "/events"),
    api.list(endpoint + "/reviews"),
  ]);
  const notified = new Set((pr.requested_reviewers ?? []).map(({ login }) => login.toLowerCase()));
  for (const event of events) {
    if (event.event === "review_requested" && event.requested_reviewer?.login)
      notified.add(event.requested_reviewer.login.toLowerCase());
  }
  for (const review of reviews) {
    if (review.state !== "PENDING" && review.user?.login)
      notified.add(review.user.login.toLowerCase());
  }
  const requested = [...config.reviewers].filter((login) => !notified.has(login));
  if (requested.length) {
    const [latest, main] = await Promise.all([readPull(api, number), currentMain(api)]);
    if (
      !candidate(latest, config) ||
      latest.state !== "open" ||
      latest.draft ||
      latest.head.sha !== pr.head.sha ||
      main !== metadata.base
    ) {
      return null;
    }
    await api.write(endpoint + "/requested_reviewers", "POST", { reviewers: requested });
  }
  return { url: pr.html_url, requested };
}

export async function authorizeSignal(api, config, run) {
  if (
    run?.conclusion !== "success" ||
    run.head_repository?.full_name !== config.repository ||
    !["pull_request", "pull_request_review"].includes(run.event)
  )
    return false;
  const pr = await activePull(api, config);
  return Boolean(
    pr && !pr.draft && pr.head.ref === run.head_branch && pr.head.sha === run.head_sha,
  );
}

async function main() {
  const env = process.env;
  const action = process.argv[2];
  requireThat(env.GITHUB_REF === "refs/heads/main", "Automation must run from main");
  requireThat(env.RELEASE_AUTOMATION_ENABLED === "true", "Stable release automation is disabled");
  const config = {
    repository: env.GITHUB_REPOSITORY,
    publication: async (client, main) => {
      const { repositoryLedger, requireFinished } =
        await import("./migration/repository-ledger.mjs");
      requireFinished(repositoryLedger(env.GITHUB_REPOSITORY).readManual());
      return publishedStable(client, main);
    },
    preview: false,
    bot: env.RELEASE_BOT_LOGIN,
    reviewers: new Set(
      (env.RELEASE_APPROVERS ?? "")
        .split(",")
        .map((name) => name.trim().replace(/^@/, "").toLowerCase())
        .filter(Boolean),
    ),
  };
  requireThat(
    /^[a-z0-9_-]+\[bot\]$/i.test(config.bot ?? "") && config.reviewers.size > 0,
    "Set RELEASE_BOT_LOGIN and RELEASE_APPROVERS first",
  );
  const api = makeGithub({
    repository: config.repository,
    token: env.GH_TOKEN,
    apiUrl: env.GITHUB_API_URL,
  });
  config.resolveStart = (number) => originalStart(api, config, number);
  config.resolveMode = async (number) => (await config.resolveStart(number)).mode;
  if (["plan", "gate", "recover-publish"].includes(action)) {
    const { repositoryLedger } = await import("./migration/repository-ledger.mjs");
    config.readLedger = () => repositoryLedger(config.repository).read();
  }
  config.reviewerIds = [];
  if (env.AGENT_RELEASE_LIVE_ENABLED === "true" && env.RELEASE_ENTRY === "prepared") {
    try {
      config.reviewerIds = JSON.parse(env.RELEASE_REVIEWER_IDS);
    } catch {}
  }
  config.allowLive =
    env.AGENT_RELEASE_LIVE_ENABLED === "true" &&
    env.RELEASE_ENTRY === "prepared" &&
    Array.isArray(config.reviewerIds) &&
    config.reviewerIds.length > 0 &&
    config.reviewerIds.every((n) => Number.isSafeInteger(n) && n > 0) &&
    SHA.test(env.RELEASE_LEDGER_ROOT ?? "") &&
    Boolean(env.FC_TRIGGER_URL?.trim());
  if (action === "signal") {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    out("eligible", String(await authorizeSignal(api, config, event.workflow_run)));
  } else if (action === "plan") {
    let policy;
    if (!env.RELEASE_SUPERSEDES) {
      const run = await api.get("/actions/runs/" + validNumber(env.GITHUB_RUN_ID));
      policy = startPolicy(run)?.policy;
      requireThat(
        env.AGENT_START_MODE === "live" &&
          config.allowLive &&
          run.path === ".github/workflows/publish.yml" &&
          run.head_branch === "main" &&
          run.event === "workflow_dispatch" &&
          run.repository?.full_name === config.repository &&
          run.id === Number(env.GITHUB_RUN_ID) &&
          policy &&
          policy === env.START_POLICY,
        "Start stable through Publish on main with live delivery enabled.",
      );
    }
    const original = env.RELEASE_SUPERSEDES
      ? await config.resolveStart(env.RELEASE_SUPERSEDES)
      : null;
    const mode = original?.mode ?? env.AGENT_START_MODE;
    policy = original ? (original.policy ?? "legacy") : policy;
    out("policy", policy);
    requireThat(mode === "test" || (mode === "live" && config.allowLive), "Release mode disabled");
    out("mode", mode);
    const plan = await prepare(api, config, {
      runId: env.GITHUB_RUN_ID,
      supersedes: env.RELEASE_SUPERSEDES,
      mode,
      policy,
    });
    if (plan.refresh) {
      out("refresh", plan.refresh);
      log("候选 #" + plan.refresh + " 的 main 基线已过期；本次运行由 Gate 接续重建。");
    } else if (plan.finished) log("此请求的候选已经结束：" + plan.finished);
    else if (plan.existing) log("已有同策略 Release PR " + plan.existing);
    else {
      const baseline = await config.publication(api, plan.base);
      if (baseline.sha === plan.base)
        return log("No commits since the published stable release; no PR or approval created.");
      requireThat(
        (await releaseVersion(api, baseline.sha)) === baseline.version,
        "Published manifests disagree with release",
      );
      out("published_sha", baseline.sha);
      out("published_version", baseline.version);
      Object.entries(plan).forEach(([name, value]) => out(name, value));
    }
  } else if (action === "check-publication") {
    const baseline = await config.publication(api, validSha(env.RELEASE_BASE));
    requireThat(
      baseline.sha === env.RELEASE_PUBLISHED_SHA &&
        baseline.version === env.RELEASE_PUBLISHED_VERSION,
      "Published baseline changed during generation",
    );
  } else if (action === "open") {
    config.liveStart = env.CANDIDATE_MODE === "live";
    config.policy = env.RELEASE_POLICY;
    requireThat(["automatic", "major", "legacy"].includes(config.policy), "Missing release policy");
    log(
      await openPreparedRelease(api, config, {
        branch: env.RELEASE_BRANCH,
        base: env.RELEASE_BASE,
        version: env.RELEASE_VERSION,
        head: env.RELEASE_HEAD,
        supersedes: env.RELEASE_SUPERSEDES,
        body: readFileSync(env.RELEASE_BODY_FILE, "utf8"),
      }),
    );
  } else if (action === "request-review") {
    const result = await requestReleaseReview(api, config, {
      runId: env.GITHUB_RUN_ID,
      supersedes: env.RELEASE_SUPERSEDES,
    });
    if (!result) log("没有需要请求审批的稳定版发布 PR。");
    else if (!result.requested.length) log("已存在审批请求或评审记录 " + result.url);
    else log("已请求 " + result.requested.join("、") + " 审批 " + result.url);
  } else if (action === "refresh") {
    log(
      "候选 #" +
        validNumber(env.REFRESH_PR) +
        " 重建状态：" +
        (await refreshCandidate(
          api,
          config,
          env.REFRESH_PR,
          env.REFRESH_MODE,
          env.GITHUB_EVENT_NAME === "workflow_dispatch",
        )),
    );
  } else if (action === "gate") {
    const proofApi = makeGithub({
      repository: config.repository,
      token: env.RELEASE_PROOF_TOKEN,
      apiUrl: env.GITHUB_API_URL,
    });
    log(await runGate(api, config, proofApi));
  } else if (action === "recover-publish") {
    log(await recoverStablePublish(api, config));
  } else if (action === "verify-publish") {
    const { RELEASE_PR: pr, RELEASE_MERGE_SHA: sha, RELEASE_VERSION: version } = env;
    requireThat(
      !config.preview && VERSION.test(version),
      "Live stable publishing is disabled or has no target version",
    );
    await originalTestStart(api, config, pr);
    log(
      "Verified stable release " +
        (await verifyMerge(api, config, pr, sha, version)) +
        " at " +
        sha,
    );
    out("sha", sha);
  } else {
    throw new Error("Unknown release automation command: " + action);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
