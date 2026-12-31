import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { relative, isAbsolute } from "node:path";

// Snapshot only committed public material before starting the agent. Never
// execute a captured command or open a path supplied by the agent.
export function publicContext(prompt, env) {
  const refs = [env.RELEASE_BASE, env.RELEASE_PUBLISHED_SHA];
  if (!refs.every((ref) => /^[a-f0-9]{40}$/.test(ref))) return;
  const git = (...args) =>
    execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 32 * 1024 * 1024,
      timeout: 3000,
    });
  const paths = new Set();
  const lines = new Set();
  for (const ref of refs) {
    for (const path of git("ls-tree", "-rz", "--name-only", ref).split("\0")) {
      if (/^[\w.][\w./-]*$/.test(path) && !/(^|\/)\.env|\.(?:pem|key|p12)$/i.test(path))
        paths.add(path);
    }
    const source = git(
      "grep",
      "-I",
      "-h",
      "--no-textconv",
      "--no-color",
      "-e",
      ".",
      ref,
      "--",
      "*.ts",
      "*.mjs",
      "*.md",
      "*.json",
      "*.yml",
    );
    for (const line of source.split("\n")) if (line.length <= 2048) lines.add(line.trim());
  }
  const secrets = Object.entries(env)
    .filter(
      ([key, value]) =>
        value &&
        /TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY|BASE_URL|TRIGGER_URL|CREDENTIAL/i.test(key),
    )
    .map(([, value]) => value);
  return { refs, paths, lines, prompt, secrets };
}

const hidden = "[redacted]";
export function failureReason(message) {
  if (typeof message !== "string") return "unknown";
  if (/timed? ?out|超时/i.test(message)) return "timeout";
  if (/permission denied|access denied|EACCES|forbidden/i.test(message)) return "permission";
  if (/no such file|not found|ENOENT/i.test(message)) return "missing";
  if (/rate limit|too many requests/i.test(message)) return "rate-limit";
  if (/network|ECONN|ENOTFOUND/i.test(message)) return "network";
  return "unknown";
}

// A credential can be an ordinary dictionary word. Check its context before
// accepting words found in public source, including natural-language labels.
const credential =
  /(?:api[-_ ]?key|access[-_ ]?key|password|token|secret|signature|credential|passwd|passphrase|密钥|密码|口令|令牌|身份证|手机号)["'\x60]?[^\S\r\n]*(?:[:=：]|is\b|为|是)/i;
const sensitive = [
  credential,
  /(?:^|[\s/"'])\.(?:env|npmrc|ssh|netrc|aws|git-credentials)\b|\b(?:id_rsa|id_ed25519)\b/i,
  /https?:|@[\w.-]+\.|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:^|[\s"'=\x60:(])(?:~?\/(?!\/)|[a-z]:\\)/i,
  /authorization|bearer\s|cookie|--(?:password|secret|api-key|token)\s/i,
  /\b(?:gh[pousr]_|github_pat_|sk-|AKIA|LTAI|eyJ)[\w-]{6,}|\b\d{10,}\b/i,
  /[\p{Cc}\p{Cf}]/u,
];
const privateBlock = /-----BEGIN [^-\n]*PRIVATE KEY|-----END [^-\n]*PRIVATE KEY/i;
const atom = /[a-zA-Z0-9_][a-zA-Z0-9_./-]*/g;
const operations =
  /^(?:git (?:diff|log|show|status|rev-parse|merge-base|ls-tree|grep)|rg|grep|cat|sed|head|tail|ls|find|wc|awk)\b/;

export function createDetails({ prompt, paths, lines, refs, secrets }) {
  const files = new Set(paths);
  const publicLines = new Set(lines);
  const words = new Set([
    "RELEASE_DECISION",
    "patch",
    "minor",
    "major",
    "hold",
    "HEAD",
    "diff",
    "status",
    "log",
    "show",
    "git",
    "sed",
    "cat",
    "awk",
    "rg",
    "grep",
    "head",
    "tail",
    "ls",
    "wc",
    "find",
    "stat",
    "short",
    "name-only",
    "oneline",
    "no-color",
    "no-ext-diff",
    "format",
    "rev-parse",
    "merge-base",
    "ls-tree",
    "is-ancestor",
    "unified",
    "numstat",
    "name-status",
  ]);
  for (const line of publicLines) for (const word of line.match(atom) ?? []) words.add(word);
  for (const path of files) words.add(path);
  for (const ref of refs) for (const length of [7, 8, 40]) words.add(ref.slice(0, length));
  const publicRef = (ref) =>
    ref === "HEAD" || (ref.length >= 7 && refs.some((value) => value.startsWith(ref)));
  function allowedWord(word) {
    const range = word.split(/\.{2,3}/);
    if (range.length === 2) return range.every(publicRef);
    return (
      words.has(word) || /^\d{1,5}(?:p|\.\d{1,4}\.\d{1,4})?$/.test(word) || /^[a-zA-Z]$/.test(word)
    );
  }
  const banned = secrets
    .filter((value) => typeof value === "string" && value.length > 0)
    .flatMap((value) => [value, encodeURIComponent(value), Buffer.from(value).toString("base64")]);
  let remaining = 2 * 1024 * 1024;
  const seen = new Map();
  const unsafe = (line) =>
    sensitive.some((pattern) => pattern.test(line)) || banned.some((value) => line.includes(value));
  function pathOf(file) {
    if (typeof file !== "string") return;
    const name = isAbsolute(file) ? relative(process.cwd(), file) : file.replace(/^\.\//, "");
    if (files.has(name) && !unsafe(name)) return name;
  }
  // Arbitrary tool output must be corroborated by the public trees. Keep
  // diff markers and line numbers, but never copy arbitrary stderr or env.
  function sourceLine(line) {
    const trimmed = line.trim();
    if (publicLines.has(trimmed) || files.has(trimmed)) return line;
    const content = trimmed.replace(/^(?:[-+]|\d+[:\t ]+)\s*/, "");
    if (publicLines.has(content)) return line;
    const match = /^([^:]+):(\d+:)?(.*)$/.exec(trimmed);
    if (match && files.has(match[1]) && publicLines.has(match[3].trim())) return line;
    if (/^@@ -[\d,]+ \+[\d,]+ @@/.test(trimmed))
      return trimmed.split("@@").slice(0, 2).join("@@") + "@@";
    if (
      /^(?:[MAD?]{1,2}\s+|(?:---|\+\+\+) [ab]\/)/.test(trimmed) &&
      files.has(trimmed.replace(/^(?:[MAD?]{1,2}\s+|(?:---|\+\+\+) [ab]\/)/, ""))
    )
      return line;
    return hidden;
  }
  function clean(value, kind, limit) {
    if (typeof value !== "string" || !value) return;
    if (remaining <= 0) return "[truncated]";
    if (privateBlock.test(value)) return hidden;
    // The value may follow a label on another line. Suppress the whole
    // free-form message rather than guessing where its value ends.
    if (kind === "message" && credential.test(value)) return hidden;
    const size = Math.min(limit, remaining);
    const result = [];
    let length = 0;
    for (const line of value.split(/\r?\n/)) {
      let safe = hidden;
      if (line.length <= 4096 && !unsafe(line)) {
        if (kind === "source") safe = sourceLine(line);
        else if (kind === "prompt") safe = line;
        else safe = line.replace(atom, (word) => (allowedWord(word) ? word : hidden));
      }
      if (length + safe.length + 1 > size) {
        result.push("[truncated]");
        break;
      }
      result.push(safe);
      length += safe.length + 1;
    }
    remaining -= length;
    return result.join("\n");
  }
  function tool(item) {
    const detail = {};
    if (item.type === "file_change" && Array.isArray(item.changes)) {
      detail.changes = item.changes.slice(0, 100).flatMap((change) => {
        const path = pathOf(change?.path);
        return path && ["add", "update", "delete"].includes(change.kind)
          ? [{ path, kind: change.kind }]
          : [];
      });
    }
    if (item.type !== "command_execution") return detail;
    if (typeof item.command === "string") {
      const command = item.command.replace(
        /^(?:\/[^ ]+\/)?(?:ba|z)?sh -lc (['"])([\s\S]*)\1$/,
        "$2",
      );
      if (
        command.length <= 2048 &&
        !/[;&<>$`\n]/.test(command) &&
        command.split("|").every((part) => operations.test(part.trim()))
      ) {
        detail.command = clean(command, "command", 2048);
        const names = (detail.command?.match(atom) ?? []).filter((name) => files.has(name));
        if (names.length) detail.files = [...new Set(names)];
      }
    }
    if (Number.isSafeInteger(item.exit_code)) detail.exitCode = item.exit_code;
    const output = item.aggregated_output;
    if (item.status === "failed") detail.reason = failureReason(output);
    if (typeof output === "string") {
      detail.outputBytes = Buffer.byteLength(output);
      detail.outputLines = output ? output.split("\n").length - Number(output.endsWith("\n")) : 0;
      detail.output = clean(output, "source", 65536);
    }
    return detail;
  }
  function link(event, item, index) {
    if (typeof item.command !== "string" || !item.command) return;
    const key = createHash("sha256").update(item.command).digest("hex");
    if (seen.has(key)) event.repeatOf = seen.get(key);
    else seen.set(key, index);
  }
  return {
    prompt: clean(prompt, "prompt", 65536),
    refs,
    tool,
    link,
    message: (text) => clean(text, "message", 24576),
  };
}
