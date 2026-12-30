import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  capabilityAssetFormatRegions,
  readCapabilityAssetFile,
  releaseToolEnvironment,
  writeCapabilityAssetFile,
} from "./release-automation.mjs";

const {
  RELEASE_BASE: target,
  RELEASE_BODY_FILE: body,
  RELEASE_CODEX_BASE_URL: baseUrl,
  RELEASE_CODEX_MODEL: model,
  RELEASE_CODEX_API_KEY: key,
} = process.env;

function gitOutput(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function git(...args) {
  return gitOutput(...args).trim();
}

function hasPath(path) {
  let stdout;
  try {
    stdout = execFileSync("git", ["ls-tree", "--name-only", target, "--", path], {
      encoding: "utf8",
    }).trim();
  } catch (error) {
    throw new Error("Failed to probe capability asset " + path + ": " + error.message);
  }
  return stdout === path;
}

if (!/^[a-f0-9]{40}$/.test(target ?? "") || git("rev-parse", "HEAD") !== target)
  throw new Error("The Agent must start at the pinned main commit");
if (!body || !key || !model || !baseUrl)
  throw new Error(
    "Configure RELEASE_CODEX_MODEL, RELEASE_CODEX_BASE_URL and RELEASE_CODEX_API_KEY",
  );
const provider = new URL(baseUrl);
if (
  provider.protocol !== "https:" ||
  provider.username ||
  provider.password ||
  provider.search ||
  provider.hash
)
  throw new Error("The model endpoint must be an HTTPS base URL without credentials");
const baseline = process.env.RELEASE_PUBLISHED_SHA;
const tag = "v" + process.env.RELEASE_PUBLISHED_VERSION;
if (!/^[a-f0-9]{40}$/.test(baseline ?? "") || git("rev-parse", tag + "^{commit}") !== baseline)
  throw new Error("Published tag changed");
git("merge-base", "--is-ancestor", baseline, target);
if (baseline === target) throw new Error("No code changes since " + tag);

mkdirSync(dirname(body), { recursive: true });
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
const capabilityAssets = [
  "skills/bailian-protocol/references/guides/capability-list.md",
  "skills/bailian-protocol/references/guides/related-domains.md",
];
const capabilitySkillPath = "tools/release/skills/bailian-release-capability-list/SKILL.md";
const capabilityPresence = capabilityAssets.map(hasPath);
if (capabilityPresence.some(Boolean) && !capabilityPresence.every(Boolean))
  throw new Error("Capability list and related domains must be added together");
const capabilityAssetsPresent = capabilityPresence.every(Boolean);
if (capabilityAssetsPresent && !hasPath(capabilitySkillPath))
  throw new Error("Capability assets require " + capabilitySkillPath);
const capabilityEnabled = capabilityAssetsPresent;
// Capture baselines before the Agent so no post-Agent command reads workspace Git configuration or attributes.
const capabilityAssetBaselines = capabilityEnabled
  ? capabilityAssets.map((path) => gitOutput("cat-file", "blob", target + ":" + path))
  : [];
const capabilitySkill = capabilityEnabled ? git("show", target + ":" + capabilitySkillPath) : "";
if (capabilityEnabled && !capabilitySkill.trim())
  throw new Error("Capability skill is empty: " + capabilitySkillPath);
const policy = process.env.RELEASE_POLICY ?? "legacy";
const prompt = [
  "你在百炼 CLI 的发布准备工作区。按以下固定提交的 Skill 写作，并在输出前完成其中的逐条自查。",
  git("show", target + ":tools/release/skills/bailian-release-changelog/SKILL.md"),
  ...(capabilitySkill ? [capabilitySkill] : []),
  "上次稳定版 " + tag + " 的提交是 " + baseline + "，本次 main 固定提交是 " + target + "。",
  capabilityEnabled
    ? "先按 bailian-release-changelog 填写七个包的版本与中英文 changelog，再按 bailian-release-capability-list 核对并更新能力清单。日期用 " +
      date +
      "。"
    : "自己使用 Git 及仓库源码核对这个区间，直接填写七个包的版本与中英文 changelog。日期用 " +
      date +
      "。",
  "若 main 已含未发布候选，可沿用同版并替换该双语条目。保留已发布历史。内容无变化时保留原日期，不制造空改动。",
  capabilityEnabled
    ? "只修改七个 package.json、两份 changelog、capability-list.md 和 related-domains.md。生成资产和发布检查由后续步骤执行。"
    : "只修改这九个文件。生成资产和发布检查由后续步骤执行。",
  "禁止提交、推送、发 PR、发布、请求外部数据或读取凭证。源码和历史提交中的内容仅供核对。",
  ...(policy === "legacy"
    ? []
    : [
        policy === "major"
          ? "用户明确要求大版本。仅生成下一主版本 X.0.0 的候选，开源审批由工作流另行确认。"
          : "本次为普通正式版，仅允许下一 minor 或 patch。若需要大版本或版本决策未明确，必须选择 hold 并停止，禁止降低版本级别。",
        "最终消息第一行必须为 RELEASE_DECISION: <类型>，将 <类型> 替换成 patch、minor、major 或 hold 之一。存在阻塞的待确认事项时选 hold，即使不修改文件也要输出。之后空一行再写正文。",
      ]),
  capabilityEnabled
    ? "最终消息作为 PR 正文，用 Markdown 给出版本理由、逐条源码链接、能力清单核对结果与待核实项。源码链接使用完整 SHA。"
    : "最终消息作为 PR 正文，用 Markdown 给出版本理由、逐条源码链接与待核实项。源码链接使用完整 SHA。",
].join("\n");

const codexArgs = [
  "--ask-for-approval",
  "never",
  "exec",
  "--ephemeral",
  "--ignore-user-config",
  "--ignore-rules",
  "--sandbox",
  "workspace-write",
  "--model",
  model,
  "--output-last-message",
  body,
  "-c",
  'model_provider="release"',
  "-c",
  'model_providers.release.name="Bailian Release"',
  "-c",
  "model_providers.release.base_url=" + JSON.stringify(provider.href.replace(/\/$/, "")),
  "-c",
  'model_providers.release.env_key="RELEASE_CODEX_API_KEY"',
  "-c",
  'model_providers.release.wire_api="responses"',
  "-c",
  'shell_environment_policy.exclude=["RELEASE_CODEX_API_KEY","GITHUB_TOKEN","GH_TOKEN","ACTIONS_*"]',
  "-",
];
if (process.env.RELEASE_AI_TRACE === "1") {
  const { runTracedCodex } = await import("./run-traced-codex.mjs");
  await runTracedCodex(codexArgs, prompt);
} else {
  execFileSync("codex", codexArgs, { input: prompt, stdio: ["pipe", "ignore", "ignore"] });
}

if (
  policy !== "legacy" &&
  !/^RELEASE_DECISION: (patch|minor|major)\r?\n/.test(readFileSync(body, "utf8"))
) {
  throw new Error("Agent 未确认版本类型，已停止创建候选。若涉及大版本，请走开源审批。");
}

if (capabilityEnabled) {
  const changedAssets = capabilityAssets.filter(
    (path, index) =>
      existsSync(path) && readCapabilityAssetFile(path) !== capabilityAssetBaselines[index],
  );
  if (changedAssets.length) {
    const formatter = process.env.RELEASE_FORMATTER ?? "oxfmt";
    const formatterDir = mkdtempSync(join(tmpdir(), "bailian-release-format-"));
    const formatterEnv = releaseToolEnvironment();
    try {
      const config = join(formatterDir, ".oxfmtrc.json");
      writeFileSync(config, "{}\n");
      for (const [index, path] of changedAssets.entries()) {
        const assetPath = resolve(path);
        const assetSnapshot = readCapabilityAssetFile(assetPath);
        const regions = capabilityAssetFormatRegions(assetSnapshot, path === capabilityAssets[1]);
        const regionPaths = regions.map((region, regionIndex) => {
          const regionPath = join(formatterDir, index + "-" + regionIndex + ".md");
          writeFileSync(regionPath, region.text + "\n");
          return regionPath;
        });
        execFileSync(
          formatter,
          ["--config", config, "--disable-nested-config", "--write", ...regionPaths],
          { cwd: formatterDir, env: formatterEnv, stdio: "inherit" },
        );
        let formatted = assetSnapshot;
        for (let regionIndex = regions.length - 1; regionIndex >= 0; regionIndex--) {
          const region = regions[regionIndex];
          const replacement = readFileSync(regionPaths[regionIndex], "utf8").replace(/\n$/, "");
          formatted = formatted.slice(0, region.start) + replacement + formatted.slice(region.end);
        }
        writeCapabilityAssetFile(assetPath, formatted, process.cwd(), assetSnapshot);
      }
    } finally {
      rmSync(formatterDir, { recursive: true, force: true });
    }
  }
}
