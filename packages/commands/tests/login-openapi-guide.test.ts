import { buildSettings, type AuthStore, type Identity, type LocalizedText } from "bailian-cli-core";
import { expect, test, vi } from "vite-plus/test";

const openInBrowser = vi.hoisted(() =>
  vi.fn<(url: string, options?: OpenPathOptions) => Promise<void>>(),
);

vi.mock("../src/commands/shared/local-server.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/commands/shared/local-server.ts")>();
  return {
    ...actual,
    openInBrowser: (url: string, options?: OpenPathOptions) => openInBrowser(url, options),
  };
});

import { openApiPasteCommand } from "bailian-cli-runtime";
import { runOpenApiGuide } from "../src/commands/auth/login-openapi-guide.ts";
import type { OpenPathOptions } from "../src/commands/shared/local-server.ts";

const identity = { binName: "bl" } as Identity;

function localize(text: LocalizedText): string {
  return typeof text === "string" ? text : text["en-US"];
}

function messageText(message: unknown): string {
  if (typeof message === "string") return message;
  if (message && typeof message === "object" && "en-US" in message) {
    return String((message as { "en-US": string })["en-US"]);
  }
  return String(message);
}

function makeDeps(options?: {
  results?: string[];
  warnings?: string[];
}): Parameters<typeof runOpenApiGuide>[0] {
  const results = options?.results;
  const warnings = options?.warnings;
  return {
    identity,
    settings: buildSettings({ flags: { output: "text" }, file: {}, env: {} }),
    authStore: {} as AuthStore,
    localize,
    output: {
      result: (_data, options) => {
        results?.push(options?.text ?? "");
      },
      warning: (message) => {
        warnings?.push(messageText(message));
      },
    },
  };
}

test("openApiPasteCommand keeps non-domestic site and explicit config", () => {
  expect(openApiPasteCommand(identity.binName)).toBe(
    "bl auth login --open-api --access-key-id <id> --access-key-secret <secret>",
  );
  expect(openApiPasteCommand(identity.binName, { site: "domestic" })).toBe(
    "bl auth login --open-api --access-key-id <id> --access-key-secret <secret> --console-site domestic",
  );
  expect(
    openApiPasteCommand(identity.binName, { site: "international", config: "release-review" }),
  ).toBe(
    "bl auth login --open-api --access-key-id <id> --access-key-secret <secret> --console-site international --config release-review",
  );
  // An explicit domestic has to survive paste-back: dropping the flag would let a
  // Profile default of `console_site: international` win on the save path.
  expect(openApiPasteCommand(identity.binName, { site: "domestic", config: "p" })).toBe(
    "bl auth login --open-api --access-key-id <id> --access-key-secret <secret> --console-site domestic --config p",
  );
});

test("runOpenApiGuide awaits browser open and reports failure without claiming success", async () => {
  const warnings: string[] = [];
  const results: string[] = [];
  openInBrowser.mockReset();
  openInBrowser.mockRejectedValue(new Error("spawn open ENOENT"));

  const result = await runOpenApiGuide(makeDeps({ results, warnings }), {
    site: "international",
    config: "release-review",
  });

  expect(result.browserOpened).toBe(false);
  expect(result.url).toMatch(/modelstudio\.console\.alibabacloud\.com\/aksk-guide/);
  expect(openInBrowser).toHaveBeenCalledOnce();
  expect(warnings.join("\n")).toMatch(/Could not open a browser automatically/);
  expect(results.join("\n")).toMatch(/--console-site international --config release-review/);
  expect(results.join("\n")).not.toMatch(/Opened the setup page/);
});

test("runOpenApiGuide marks browserOpened when open succeeds", async () => {
  openInBrowser.mockReset();
  openInBrowser.mockResolvedValue(undefined);

  const result = await runOpenApiGuide(makeDeps(), { site: "domestic", noBrowser: false });

  expect(result.browserOpened).toBe(true);
  expect(openInBrowser).toHaveBeenCalledOnce();
  // 上限是引导自己选的，不是共享默认：其他调用方仍不设 timeout。
  expect(openInBrowser).toHaveBeenCalledWith(expect.any(String), { timeoutMs: 5_000 });
});

test("runOpenApiGuide prints the paste command before the opener resolves", async () => {
  let releaseOpen: () => void = () => undefined;
  openInBrowser.mockReset();
  openInBrowser.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        releaseOpen = resolve;
      }),
  );

  const results: string[] = [];
  const pendingGuide = runOpenApiGuide(makeDeps({ results }), { site: "international" });

  // A hanging `open` / `xdg-open` must not withhold the actionable output.
  await new Promise((resolve) => setImmediate(resolve));
  expect(results.join("\n")).toMatch(
    /--access-key-id <id> --access-key-secret <secret> --console-site international/,
  );

  releaseOpen();
  expect((await pendingGuide).browserOpened).toBe(true);
});

test("runOpenApiGuide 在打开器被上限杀掉时报「未确认」而不是「失败」", async () => {
  const warnings: string[] = [];
  const results: string[] = [];
  openInBrowser.mockReset();
  openInBrowser.mockRejectedValue(
    Object.assign(new Error("Command failed: open https://example.com"), {
      killed: true,
      signal: "SIGTERM",
    }),
  );

  const result = await runOpenApiGuide(makeDeps({ results, warnings }), { site: "domestic" });

  expect(result.browserOpened).toBe(false);
  expect(warnings.join("\n")).toMatch(/Could not confirm the browser opened/);
  expect(warnings.join("\n")).not.toMatch(/Could not open a browser automatically/);
  // 超时同样不能影响可操作输出：粘贴命令在等待之前就已打印。
  expect(results.join("\n")).toMatch(/--access-key-id <id>/);
});

test("runOpenApiGuide with --no-browser skips openInBrowser", async () => {
  openInBrowser.mockReset();

  const results: string[] = [];
  const result = await runOpenApiGuide(
    {
      ...makeDeps({ results }),
      localize: (text) => (typeof text === "string" ? text : text["zh-CN"]),
    },
    { noBrowser: true },
  );

  expect(results.join("\n")).toContain("请替换占位符并在本地运行以下命令保存密钥对");
  expect(result.browserOpened).toBe(false);
  expect(openInBrowser).not.toHaveBeenCalled();
});
