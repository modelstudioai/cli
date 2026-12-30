import { httpTransport, buildSettings } from "bailian-cli-core";
import http from "node:http";
import { Readable } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { ExitCode, type AuthStore, type Identity, type Settings } from "bailian-cli-core";

const openInBrowser = vi.hoisted(() => vi.fn<(url: string) => Promise<void>>());

vi.mock("../src/commands/shared/local-server.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/commands/shared/local-server.ts")>();
  return {
    ...actual,
    openInBrowser: (url: string) => openInBrowser(url),
  };
});

import { createOutputReporter } from "bailian-cli-runtime";

import { renderLoginPage } from "../src/commands/auth/login-page.ts";

import {
  runConsoleLogin,
  runConsoleTokenLogin,
  type LoginDeps,
} from "../src/commands/auth/login-console.ts";

function callbackTarget(loginUrl: string): { port: number; state: string } {
  const notice = new URL(loginUrl).searchParams.get("notice");
  if (!notice) throw new Error("login URL is missing notice");
  const callback = new URL(`http://${notice}`);
  const state = callback.searchParams.get("state");
  if (!callback.port || !state) throw new Error("login URL is missing callback state");
  return { port: Number(callback.port), state };
}

function postCallback(port: number, state: string, body: Record<string, string>): Promise<number> {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: `/?state=${encodeURIComponent(state)}`,
        method: "POST",
        agent: false,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
          connection: "close",
        },
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.on("error", reject);
    request.end(payload);
  });
}

test.each([false, true])(
  "控制台回调只有会话时提示按需创建或导入 API Key quiet=%s",
  async (quiet) => {
    const stderr: string[] = [];
    const write = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    const saved: unknown[] = [];
    let loginUrl = "";
    openInBrowser.mockReset();
    openInBrowser.mockImplementation(async (url) => {
      loginUrl = url;
    });

    const pending = runConsoleLogin(
      "https://bailian.console.aliyun.com",
      {
        identity: { binName: "bl" } as Identity,
        settings: buildSettings({
          flags: { output: "text", quiet },
          file: { telemetry: false },
          env: {},
        }),
        output: createOutputReporter({
          settings: buildSettings({ flags: { output: "text", quiet }, file: {}, env: {} }),
          localize: (text) => (typeof text === "string" ? text : text["zh-CN"]),
        }).output,
        authStore: {
          path: "/tmp/bailian/config.json",
          login: async (patch: unknown) => {
            saved.push(patch);
          },
        } as unknown as AuthStore,
        localize: (text) => (typeof text === "string" ? text : text["zh-CN"]),
      },
      { needApiKey: true },
    );

    try {
      await vi.waitFor(() => {
        if (!loginUrl) throw new Error("waiting for login URL");
      });
      expect(loginUrl).not.toContain("needapikey");
      // 结果卡需要 CLI 的 config 名；state 仍嵌在 notice 值内，profile 是独立参数。
      expect(new URL(loginUrl).searchParams.get("profile")).toBe("default");
      const target = callbackTarget(loginUrl);
      const status = await postCallback(target.port, target.state, {
        access_token: "console-token",
        console_region: "cn-beijing",
        console_site: "domestic",
      });
      expect(status).toBe(200);
      await pending;
    } finally {
      write.mockRestore();
    }

    expect(saved).toEqual([
      expect.objectContaining({
        access_token: "console-token",
        console_region: "cn-beijing",
        console_site: "domestic",
      }),
    ]);
    expect(stderr.join("")).toContain("已保存控制台会话");
    expect(stderr.join("")).toContain("bl auth login --api-key <key>");
    expect(stderr.join("")).not.toContain("console-token");
  },
);

async function startLoginProbe(
  options: { noBrowser?: boolean; onListening?: () => void | Promise<void> } = {},
  browser: "normal" | "failed" | "fast" | "pending" = "normal",
  settingsOverrides: Partial<Settings> = {},
) {
  const output: string[] = [];
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    output.push(String(chunk));
    return true;
  });
  const save = vi.fn<(patch: unknown) => Promise<void>>().mockResolvedValue(undefined);
  let lastLogin:
    | {
        kind: "console";
        configName: string;
        site: "domestic" | "international";
        uid?: string;
        workspaceId?: string;
      }
    | undefined;
  let openedUrl = "";
  let settled = false;
  openInBrowser.mockReset();
  openInBrowser.mockImplementation(async (url) => {
    openedUrl = url;
    if (browser === "failed") throw new Error("browser unavailable");
    if (browser === "fast") {
      const target = callbackTarget(url);
      await postCallback(target.port, target.state, { access_token: "fast-token" });
    }
    if (browser === "pending") await new Promise(() => {});
  });
  const pending = runConsoleLogin(
    "https://modelstudio.console.alibabacloud.com",
    {
      identity: { binName: "bl" } as Identity,
      settings: {
        ...buildSettings({ flags: { output: "text" }, file: { telemetry: false }, env: {} }),
        ...settingsOverrides,
      },
      output: createOutputReporter({
        settings: buildSettings({ flags: { output: "text" }, file: {}, env: {} }),
        localize: (text) => (typeof text === "string" ? text : text["zh-CN"]),
      }).output,
      authStore: {
        path: "/unused/config.json",
        login: save,
        get lastLogin() {
          return lastLogin;
        },
      } as unknown as AuthStore,
      localize: (text) => (typeof text === "string" ? text : text["zh-CN"]),
    },
    options,
  ).then(
    () => {
      settled = true;
      return undefined;
    },
    (error: unknown) => {
      settled = true;
      return error;
    },
  );
  const getUrl = () =>
    openedUrl || output.join("").match(/https:\/\/\S+\/console-login\?\S+/)?.[0] || "";
  await vi.waitFor(() => expect(getUrl()).not.toBe(""));
  const target = callbackTarget(getUrl());
  const callbackUrl = `http://127.0.0.1:${target.port}/?state=${target.state}`;
  return {
    output,
    save,
    pending,
    callbackUrl,
    setLastLogin(result: typeof lastLogin) {
      lastLogin = result;
    },
    async cleanup() {
      if (!settled) {
        await postCallback(target.port, target.state, { access_token: "cleanup-token" }).catch(
          () => {},
        );
      }
      await pending;
      stderr.mockRestore();
    },
  };
}

const INTERNATIONAL_ORIGIN = "https://modelstudio.console.alibabacloud.com";

test.each(["disabled", "lookup-failed", "verified"] as const)(
  "缺少回调站点和地域时始终保存登录目标，遥测=%s",
  async (mode) => {
    const uid = "123456789012345678";
    const transport = vi.spyOn(httpTransport, "fetch").mockImplementation(async () => {
      if (mode !== "verified") throw new Error("fixture lookup unavailable");
      return Response.json({
        data: {
          success: true,
          DataV2: {
            data: {
              success: true,
              data: {
                loginStatus: "ALIYUN_LOGINED",
                aliyun: { uid, ...(mode === "verified" ? { parentUid: uid } : {}) },
              },
            },
          },
        },
      });
    });
    const probe = await startLoginProbe({}, "normal", {
      consoleRegion: "ap-southeast-1",
      consoleSite: "international",
      telemetry: mode !== "disabled",
    });
    try {
      const result = await fetch(probe.callbackUrl, {
        method: "POST",
        body: JSON.stringify({ access_token: "fixture-token" }),
      });
      expect(result.status).toBe(200);
      expect(await probe.pending).toBeUndefined();
      expect(probe.save).toHaveBeenCalledWith(
        expect.objectContaining({
          access_token: "fixture-token",
          console_site: "international",
          console_region: "ap-southeast-1",
        }),
      );
      const patch = probe.save.mock.calls[0]?.[0] as { accountUid?: string } | undefined;
      expect(patch?.accountUid).toBe(mode === "verified" ? uid : undefined);
      // Identity lookup and persistence both follow the telemetry switch.
      expect(transport).toHaveBeenCalledTimes(mode === "disabled" ? 0 : 1);
      const body = await result.text();
      if (mode === "verified") {
        expect(body).toContain("1234****5678");
      } else {
        expect(body).not.toContain("1234****5678");
        expect(body).toContain("未知");
      }
    } finally {
      await probe.cleanup();
      transport.mockRestore();
    }
  },
);

test("控制台成功页展示脱敏账号、业务空间与 profile，脚本仅 nonce 白名单且不复述令牌", async () => {
  const uid = "123456789012345678";
  const transport = vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    Response.json({
      data: {
        success: true,
        DataV2: {
          data: {
            success: true,
            data: { loginStatus: "ALIYUN_LOGINED", aliyun: { uid, parentUid: uid } },
          },
        },
      },
    }),
  );
  const probe = await startLoginProbe({}, "normal", { telemetry: true });
  try {
    const response = await fetch(`${probe.callbackUrl}&workspace_id=ws_demo_1234`, {
      method: "POST",
      body: JSON.stringify({ access_token: "page-token" }),
    });
    expect(response.status).toBe(200);
    expect(await probe.pending).toBeUndefined();
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    const body = await response.text();
    expect(body).toContain("百炼 CLI 登录成功");
    expect(body).toContain("1234****5678");
    expect(body).toContain("ws_d****1234");
    expect(body).not.toContain("ws_demo_1234");
    // The Console page also offers the other site, which the OAuth page must not.
    expect(body).toContain("中国站");
    expect(body).toContain("profile default");
    expect(body).toContain("https://modelstudio.console.alibabacloud.com");
    expect(body).not.toContain("page-token");
    expect(body.match(/<script/g) ?? []).toHaveLength(1);
    expect(body).toMatch(/<script nonce="[A-Za-z0-9_-]+">/);
  } finally {
    await probe.cleanup();
    transport.mockRestore();
  }
});

test("成功页展示实际落盘的 Profile 与业务空间，而不是回调缺省值", async () => {
  const probe = await startLoginProbe({}, "normal", {
    telemetry: false,
    configName: "token-plan",
  });
  probe.save.mockImplementation(async () => {
    probe.setLastLogin({
      kind: "console",
      configName: "default",
      site: "domestic",
      workspaceId: "ws_existing_1234",
    });
  });
  try {
    const response = await fetch(probe.callbackUrl, {
      method: "POST",
      body: JSON.stringify({ access_token: "persisted-token" }),
    });
    expect(response.status).toBe(200);
    expect(await probe.pending).toBeUndefined();
    const body = await response.text();
    expect(body).toContain("profile default");
    expect(body).not.toContain("profile token-plan");
    expect(body).toContain("ws_e****1234");
    expect(body).not.toContain("默认业务空间");
    expect(body).not.toContain("ws_existing_1234");
  } finally {
    await probe.cleanup();
  }
});

test("无效 state 失败页按国际站展示且不带凭证，不结束正在等待的登录", async () => {
  const transport = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("lookup down"));
  const probe = await startLoginProbe();
  try {
    const foreignState = probe.callbackUrl.replace(/state=[^&]+/, "state=other-session");
    const response = await fetch(foreignState, {
      method: "POST",
      body: JSON.stringify({ access_token: "bad-state-token" }),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain("text/html");
    const body = await response.text();
    expect(body).toContain("百炼 CLI 登录未完成");
    expect(body).toContain("无效的 state");
    expect(body).not.toContain("bad-state-token");
    // Early failures still know their console origin: international here, switch back to domestic.
    expect(body).toContain("当前在 国际站");
    expect(body).toContain('href="https://bailian.console.aliyun.com"');
    expect(body).toContain(
      "https://docs.modelstudio.console.alibabacloud.com/zh/model-studio/cli/overview",
    );
    expect(body).not.toContain(
      "docs.bailian.console.aliyun.com/zh/model-studio/cli/best-practices",
    );
    // A forged callback must not consume the pending login or reach the network.
    expect(probe.save).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  } finally {
    await probe.cleanup();
    transport.mockRestore();
  }
});

test("保存失败页只返回安全摘要，详细错误留在终端且不泄漏本机路径和凭据", async () => {
  const probe = await startLoginProbe();
  const secretToken = "token-for-page";
  const secretKey = "key-for-page";
  const failure = Object.assign(
    new Error(
      `EACCES: permission denied, open '/Users/alice/.bailian/config.json' ${secretToken} ${secretKey}`,
    ),
    { code: "EACCES" },
  );
  probe.save.mockRejectedValue(failure);
  try {
    const response = await fetch(probe.callbackUrl, {
      method: "POST",
      body: JSON.stringify({ access_token: secretToken, api_key: secretKey }),
    });
    expect(response.status).toBe(500);
    expect(await probe.pending).toBe(failure);
    const body = await response.text();
    expect(body).toContain("百炼 CLI 登录未完成");
    expect(body).toContain("保存凭证失败，请返回终端查看详情。");
    expect(body).not.toContain("EACCES");
    expect(body).not.toContain("/Users/alice");
    expect(body).not.toContain(".bailian/config.json");
    expect(body).not.toContain(secretToken);
    expect(body).not.toContain(secretKey);
  } finally {
    await probe.cleanup();
  }
});

test("onListening 在本机回调端口 bind 成功后触发，早于浏览器回调完成", async () => {
  let listening = false;
  const probe = await startLoginProbe({
    onListening: () => {
      listening = true;
    },
  });
  try {
    expect(listening).toBe(true);
    const response = await fetch(probe.callbackUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: INTERNATIONAL_ORIGIN,
      },
      body: JSON.stringify({ access_token: "listen-ready-token" }),
    });
    expect(response.status).toBe(200);
    await probe.pending;
    expect(probe.save).toHaveBeenCalled();
  } finally {
    await probe.cleanup();
  }
});

test("回调只允许登录站点的 Origin，按需响应 PNA，并保留 state 校验", async () => {
  const probe = await startLoginProbe();
  try {
    const preflight = await fetch(probe.callbackUrl, {
      method: "OPTIONS",
      headers: {
        Origin: INTERNATIONAL_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Private-Network": "true",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(INTERNATIONAL_ORIGIN);
    expect(preflight.headers.get("access-control-allow-private-network")).toBe("true");
    expect(preflight.headers.get("vary")).toContain("Origin");
    const ordinary = await fetch(probe.callbackUrl, {
      method: "OPTIONS",
      headers: { Origin: INTERNATIONAL_ORIGIN },
    });
    expect(ordinary.headers.has("access-control-allow-private-network")).toBe(false);
    for (const method of ["OPTIONS", "POST"]) {
      const rejected = await fetch(probe.callbackUrl, {
        method,
        headers: { Origin: "https://untrusted.example" },
        ...(method === "POST" ? { body: JSON.stringify({ access_token: "forged-token" }) } : {}),
      });
      expect(rejected.status).toBe(403);
      expect(rejected.headers.has("access-control-allow-origin")).toBe(false);
    }
    const badState = await fetch(probe.callbackUrl.replace(/state=.*/, "state=wrong"), {
      method: "POST",
      headers: { Origin: INTERNATIONAL_ORIGIN },
      body: JSON.stringify({ access_token: "forged-token" }),
    });
    expect(badState.status).toBe(400);
    expect(badState.headers.get("access-control-allow-origin")).toBe(INTERNATIONAL_ORIGIN);
    const noCredential = await fetch(probe.callbackUrl, {
      method: "POST",
      body: JSON.stringify({ console_site: "international" }),
    });
    expect(noCredential.status).toBe(400);
    expect(probe.save).not.toHaveBeenCalled();
    const valid = await fetch(probe.callbackUrl, {
      method: "POST",
      headers: { Origin: INTERNATIONAL_ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ access_token: "valid-token", console_site: "international" }),
    });
    expect(valid.status).toBe(200);
    expect(valid.headers.get("access-control-allow-origin")).toBe(INTERNATIONAL_ORIGIN);
    expect(await probe.pending).toBeUndefined();
    expect(probe.save).toHaveBeenCalledTimes(1);
    expect(probe.output.join("")).not.toContain("valid-token");
    expect(probe.output.join("")).toContain("/console-login?notice=");
  } finally {
    await probe.cleanup();
  }
});

test("--no-browser 打印登录地址但不启动浏览器，仍接受回调", async () => {
  const probe = await startLoginProbe({ noBrowser: true });
  try {
    expect(openInBrowser).not.toHaveBeenCalled();
    expect(probe.output.join("")).toContain("/console-login?notice=");
    const response = await fetch(probe.callbackUrl, {
      method: "POST",
      body: JSON.stringify({ access_token: "manual-browser-token" }),
    });
    expect(response.status).toBe(200);
    expect(await probe.pending).toBeUndefined();
  } finally {
    await probe.cleanup();
  }
});

test("没有回调时超时失败，不写凭证，并关闭监听端口", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const probe = await startLoginProbe({ noBrowser: true });
  try {
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    expect(await probe.pending).toMatchObject({ exitCode: ExitCode.TIMEOUT });
    expect(probe.save).not.toHaveBeenCalled();
    await expect(fetch(probe.callbackUrl)).rejects.toThrow();
  } finally {
    vi.useRealTimers();
    await probe.cleanup();
  }
});

test("保存失败向可信页面返回可读错误，登录失败且不泄漏凭证", async () => {
  const probe = await startLoginProbe();
  const failure = new Error("disk unavailable");
  probe.save.mockRejectedValue(failure);
  try {
    const response = await fetch(probe.callbackUrl, {
      method: "POST",
      headers: { Origin: INTERNATIONAL_ORIGIN },
      body: JSON.stringify({ access_token: "failed-token" }),
    });
    expect(response.status).toBe(500);
    expect(response.headers.get("access-control-allow-origin")).toBe(INTERNATIONAL_ORIGIN);
    expect(await probe.pending).toBe(failure);
    expect(probe.output.join("")).not.toContain("failed-token");
  } finally {
    await probe.cleanup();
  }
});

test("回调在保存期间断开，保存结束后登录仍能完成并关闭端口", async () => {
  // 保留真实 HTTP 服务；只记录实例以在回归失败时清理监听资源。
  const servers = vi.spyOn(http, "createServer");
  const probe = await startLoginProbe();
  const server = servers.mock.results[0]!.value as http.Server;
  let finishSave!: () => void;
  const saving = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  probe.save.mockImplementation(() => saving);
  const disconnected = new Promise<void>((resolve) => {
    server.once("connection", (socket) => socket.once("close", resolve));
  });
  const request = http.request(probe.callbackUrl, { method: "POST", agent: false });
  request.on("error", () => {});
  request.end(JSON.stringify({ access_token: "disconnected-token" }));
  let completed = false;
  void probe.pending.then(() => {
    completed = true;
  });
  try {
    await vi.waitFor(() => expect(probe.save).toHaveBeenCalledTimes(1));
    const duplicate = await fetch(probe.callbackUrl, {
      method: "POST",
      body: JSON.stringify({ access_token: "duplicate-token" }),
    });
    expect(duplicate.status).toBe(202);
    const duplicateBody = await duplicate.text();
    expect(duplicateBody).toContain("正在完成登录");
    expect(duplicateBody).not.toContain("凭证未保存");
    request.destroy();
    await disconnected;
    finishSave();
    await vi.waitFor(() => expect(completed).toBe(true));
    expect(await probe.pending).toBeUndefined();
    await expect(fetch(probe.callbackUrl)).rejects.toThrow();
  } finally {
    finishSave();
    request.destroy();
    server.close();
    server.closeAllConnections();
    await probe.cleanup();
    servers.mockRestore();
  }
});

test.each(["failed", "fast", "pending"] as const)(
  "浏览器 %s 不阻止收到回调后完成登录",
  async (browser) => {
    const probe = await startLoginProbe({}, browser);
    try {
      expect(probe.output.join("")).toContain("/console-login?notice=");
      if (browser !== "fast") {
        const response = await fetch(probe.callbackUrl, {
          method: "POST",
          body: JSON.stringify({ access_token: "browser-token" }),
        });
        expect(response.status).toBe(200);
      }
      expect(await probe.pending).toBeUndefined();
      expect(probe.save).toHaveBeenCalledTimes(1);
    } finally {
      await probe.cleanup();
    }
  },
);

test.each(["tty", "json", "bearer", "multiple"])(
  "stdin 拒绝 %s 输入，不读取交互凭证或调用远端",
  async (kind) => {
    const input = Readable.from([
      kind === "json"
        ? '{"access_token":"secret"}'
        : kind === "bearer"
          ? "Bearer secret"
          : "first\nsecond",
    ]);
    Object.defineProperty(input, "isTTY", { configurable: true, value: kind === "tty" });
    const stdin = vi.spyOn(process, "stdin", "get").mockReturnValue(input as typeof process.stdin);
    const fetchSpy = vi.spyOn(httpTransport, "fetch");
    try {
      await expect(
        runConsoleTokenLogin(
          { settings: buildSettings({ flags: {}, file: {}, env: {} }) } as LoginDeps,
          {
            site: "international",
            region: "ap-southeast-1",
          },
        ),
      ).rejects.toMatchObject({ exitCode: ExitCode.USAGE });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      stdin.mockRestore();
      fetchSpy.mockRestore();
      input.destroy();
    }
  },
);

test("结果页只在父账号关系已核验时区分主账号与 RAM 用户", () => {
  const localize = (text: string | { readonly "en-US": string; readonly "zh-CN": string }) =>
    typeof text === "string" ? text : text["zh-CN"];
  const render = (identity: { accountUid: string; userId: string; parentUidVerified?: boolean }) =>
    renderLoginPage(
      {
        kind: "oauth",
        status: "success",
        identity: { profileName: "p", site: "domestic", ...identity },
      },
      localize,
    ).body;
  const unverified = render({ accountUid: "12345678", userId: "12345678" });
  expect(unverified).toContain("未知");
  expect(unverified).not.toContain("主账号");
  expect(unverified).not.toContain("RAM 用户");
  expect(render({ accountUid: "12345678", userId: "12345678", parentUidVerified: true })).toContain(
    "主账号",
  );
  expect(render({ accountUid: "12345678", userId: "87654321", parentUidVerified: true })).toContain(
    "RAM 用户",
  );
});

test("OAuth 结果页按站点选择文档语言，国内固定中文、国际默认英文并内嵌另一语言 href", () => {
  const localize =
    (language: "en-US" | "zh-CN") =>
    (text: string | { readonly "en-US": string; readonly "zh-CN": string }) =>
      typeof text === "string" ? text : text[language];
  const render = (site: "domestic" | "international", language: "en-US" | "zh-CN" = "en-US") =>
    renderLoginPage(
      {
        kind: "oauth",
        status: "success",
        identity: { profileName: "p", site, accountUid: "12345678", userId: "12345678" },
      },
      localize(language),
    ).body;
  for (const language of ["en-US", "zh-CN"] as const) {
    const domestic = render("domestic", language);
    expect(domestic).toContain('<html lang="zh-CN"');
    expect(domestic).toContain(
      'href="https://docs.bailian.console.aliyun.com/zh/model-studio/cli/best-practices"',
    );
    expect(domestic).toContain(
      'href="https://docs.bailian.console.aliyun.com/zh/model-studio/cli/overview"',
    );
    expect(domestic).toContain(
      'data-href-en="https://docs.bailian.console.aliyun.com/en/model-studio/cli/overview"',
    );
    expect(domestic).not.toContain('id="language-trigger"');
  }
  for (const language of ["en-US", "zh-CN"] as const) {
    const international = render("international", language);
    expect(international).toContain('<html lang="en-US"');
    expect(international).toContain('id="language-trigger"');
    expect(international).toContain(
      'href="https://docs.modelstudio.console.alibabacloud.com/en/model-studio/cli/overview"',
    );
    expect(international).toContain(
      'data-href-zh="https://docs.modelstudio.console.alibabacloud.com/zh/model-studio/cli/overview"',
    );
    expect(international).not.toContain("best-practices");
    expect(international).not.toContain("docs.bailian.console.aliyun.com");
  }
});
