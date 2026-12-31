/**
 * bailian-opd scripts must carry the user's `--training-type` through to every
 * `bl` call (two parameter queries, run preview, create) and dedup a failed
 * create only against jobs of the same server-side training_type. A fake `bl`
 * entry records argv; nothing touches the network or the real CLI.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

const scriptsDirectory = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../skills/bailian-opd/scripts",
);

/**
 * Fake `bl`: appends each argv (JSON) to <root>/calls.log, then answers from
 * <root>/responses/<n>.json in call order (exit code + stdout), defaulting to
 * exit 0 with `{}`. `failNextWith` writes a stderr-only usage error response.
 */
const fakeBlSource = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const root = process.env.FAKE_BL_ROOT;
const argv = process.argv.slice(2);
appendFileSync(join(root, "calls.log"), JSON.stringify(argv) + "\\n");
const counter = Number(readFileSync(join(root, "counter"), "utf8").trim() || "0");
writeFileSync(join(root, "counter"), String(counter + 1));
const responsePath = join(root, "responses", counter + ".json");
const response = existsSync(responsePath) ? JSON.parse(readFileSync(responsePath, "utf8")) : {};
process.stdout.write(response.stdout ?? "{}");
if (response.stderr) process.stderr.write(response.stderr);
process.exit(response.exitCode ?? 0);
`;

let workRoot: string;
let callLog: string;
let responsesDirectory: string;
let fakeBlEntry: string;

beforeAll(() => {
  workRoot = mkdtempSync(join(tmpdir(), "opd-skill-training-type-"));
  callLog = join(workRoot, "calls.log");
  writeFileSync(callLog, "");
  writeFileSync(join(workRoot, "counter"), "0");
  responsesDirectory = join(workRoot, "responses");
  mkdirSync(responsesDirectory);
  fakeBlEntry = join(workRoot, "fake-bl.mjs");
  writeFileSync(fakeBlEntry, fakeBlSource);
});

afterAll(() => {
  rmSync(workRoot, { recursive: true, force: true });
});

function resetCalls(): void {
  writeFileSync(callLog, "");
  writeFileSync(join(workRoot, "counter"), "0");
  for (const name of ["params-probe.json"]) rmSync(join(responsesDirectory, name), { force: true });
}

function calls(): string[][] {
  return readFileSync(callLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
}

/** Run one skill script against the fake bl with an isolated environment. */
function runScript(name: string, args: string[]) {
  return spawnSync(process.execPath, [join(scriptsDirectory, name), ...args], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: workRoot,
      FAKE_BL_ROOT: workRoot,
      BAILIAN_BL_ENTRY: fakeBlEntry,
      NO_COLOR: "1",
    },
  });
}

test("preflight forwards --training-type to both parameter queries and the run preview", () => {
  resetCalls();
  // Authorize probe, hyper params, resource params, dry-run: all exit 0.
  const result = runScript("opd-preflight.mjs", [
    "--base-model",
    "qwen3.5-27b",
    "--teacher-model",
    "qwen3.8-max",
    "--training-type",
    "pg-opd-lora",
    "--datasets",
    "file-train",
    "--mtu-spec",
    "MTU4",
    "--mtu-count",
    "80",
    "--workspace-id",
    "ws-xxx",
    "--skip-authorize",
    "--caller-name",
    "test",
  ]);
  expect(result.status, result.stderr).toBeLessThanOrEqual(1); // 0 pass / 1 blocked; never a crash (2)
  const recorded = calls();
  const paramsCalls = recorded.filter((argv) => argv.includes("params"));
  expect(paramsCalls).toHaveLength(2);
  for (const argv of paramsCalls) {
    expect(argv[argv.indexOf("--training-type") + 1]).toBe("pg-opd-lora");
    expect(argv[argv.indexOf("--workspace-id") + 1]).toBe("ws-xxx");
  }
  expect(paramsCalls.map((argv) => argv[argv.indexOf("--param-type") + 1])).toEqual([
    "hyper",
    "resource",
  ]);
  const preview = recorded.find((argv) => argv.includes("run") && argv.includes("--dry-run"));
  expect(preview).toBeDefined();
  expect(preview![preview!.indexOf("--training-type") + 1]).toBe("pg-opd-lora");
  expect(preview![preview!.indexOf("--mtu-count") + 1]).toBe("80");
});

test("preflight rejects an unknown --training-type before calling bl", () => {
  resetCalls();
  const result = runScript("opd-preflight.mjs", [
    "--base-model",
    "qwen3.5-27b",
    "--teacher-model",
    "qwen3.8-max",
    "--training-type",
    "lora",
    "--datasets",
    "file-train",
  ]);
  expect(result.status).toBe(2);
  expect(result.stderr).toMatch(/--training-type must be one of/);
  expect(calls()).toEqual([]);
});

test("submit forwards --training-type, dedups only the same training type and passes the workspace to list", () => {
  resetCalls();
  // Call order: opd run (create) fails; finetune list; opd get for each candidate.
  writeFileSync(
    join(responsesDirectory, "0.json"),
    JSON.stringify({ exitCode: 1, stderr: "Create failed." }),
  );
  writeFileSync(
    join(responsesDirectory, "1.json"),
    JSON.stringify({
      stdout: JSON.stringify({
        items: [
          {
            job_id: "job-lora",
            base_model: "qwen3.5-27b",
            training_type: "pg_opd_lora",
            status: "RUNNING",
          },
          {
            job_id: "job-full",
            base_model: "qwen3.5-27b",
            training_type: "pg_opd",
            status: "RUNNING",
          },
          {
            job_id: "job-other",
            base_model: "qwen3.5-9b",
            training_type: "pg_opd_lora",
            status: "RUNNING",
          },
        ],
      }),
    }),
  );
  // Both `opd get` calls report the requested teacher.
  for (const index of [2, 3]) {
    writeFileSync(
      join(responsesDirectory, `${index}.json`),
      JSON.stringify({ stdout: JSON.stringify({ output: { teacher_model: "qwen3.8-max" } }) }),
    );
  }
  const result = runScript("opd-submit.mjs", [
    "--base-model",
    "qwen3.5-27b",
    "--teacher-model",
    "qwen3.8-max",
    "--training-type",
    "pg-opd-lora",
    "--datasets",
    "file-train",
    "--workspace-id",
    "ws-xxx",
    "--confirmed",
  ]);
  expect(result.status).toBe(1);
  const report = JSON.parse(result.stdout) as {
    duplicate_check: { candidates: Array<{ job_id: string; training_type: string }> };
  };
  expect(report.duplicate_check.candidates.map((candidate) => candidate.job_id)).toEqual([
    "job-lora",
  ]);
  expect(report.duplicate_check.candidates[0]!.training_type).toBe("pg_opd_lora");

  const recorded = calls();
  const createCalls = recorded.filter((argv) => argv.includes("run"));
  expect(createCalls).toHaveLength(1);
  expect(createCalls[0]![createCalls[0]!.indexOf("--training-type") + 1]).toBe("pg-opd-lora");
  const listCall = recorded.find((argv) => argv[0] === "finetune" && argv[1] === "list");
  expect(listCall![listCall!.indexOf("--workspace-id") + 1]).toBe("ws-xxx");
  // Only the same-type candidate is fetched for detail; the full-parameter and
  // other-student records are never inspected.
  const getCalls = recorded.filter((argv) => argv.includes("get"));
  expect(getCalls.map((argv) => argv[argv.indexOf("--job-id") + 1])).toEqual(["job-lora"]);
});

test("submit stops when the installed CLI rejects --training-type instead of retrying without it", () => {
  resetCalls();
  writeFileSync(
    join(responsesDirectory, "0.json"),
    JSON.stringify({ exitCode: 2, stderr: "Unknown flag: --training-type" }),
  );
  const result = runScript("opd-submit.mjs", [
    "--base-model",
    "qwen3.5-27b",
    "--teacher-model",
    "qwen3.8-max",
    "--training-type",
    "pg-opd-lora",
    "--datasets",
    "file-train",
    "--confirmed",
  ]);
  expect(result.status).toBe(1);
  expect(result.stdout).toMatch(/Unknown flag: --training-type/);
  const recorded = calls();
  // Exactly one create attempt carrying the option: never a second run without it.
  expect(recorded.filter((argv) => argv.includes("run"))).toHaveLength(1);
  expect(recorded[0]![recorded[0]!.indexOf("--training-type") + 1]).toBe("pg-opd-lora");
});
