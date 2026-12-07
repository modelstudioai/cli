import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

const spawnSync = vi.hoisted(() =>
  vi.fn(() => ({ status: 0, stdout: "", stderr: "", error: undefined })),
);

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawnSync };
});

import { defaultSpawnRunner } from "../src/utils/npm-package-update.ts";

const originalPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
}

beforeEach(() => {
  spawnSync.mockClear();
  setPlatform(originalPlatform);
});

afterEach(() => {
  setPlatform(originalPlatform);
});

test("windows command scripts are launched with a shell and executables are not", () => {
  setPlatform("win32");
  defaultSpawnRunner({ command: "C:\\Program Files\\nodejs\\npm.cmd", args: ["root", "-g"] });
  expect(spawnSync).toHaveBeenCalledWith(
    "C:\\Program Files\\nodejs\\npm.cmd",
    ["root", "-g"],
    expect.objectContaining({ shell: true }),
  );

  defaultSpawnRunner({ command: "C:\\Program Files\\nodejs\\node.exe", args: ["--version"] });
  expect(spawnSync).toHaveBeenLastCalledWith(
    "C:\\Program Files\\nodejs\\node.exe",
    ["--version"],
    expect.objectContaining({ shell: false }),
  );

  setPlatform("linux");
  defaultSpawnRunner({ command: "/usr/bin/npm", args: ["root", "-g"] });
  expect(spawnSync).toHaveBeenLastCalledWith(
    "/usr/bin/npm",
    ["root", "-g"],
    expect.objectContaining({ shell: false }),
  );
});
