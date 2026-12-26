// Run after vp pack. Separate Node processes exercise Hook stdin, MCP stdio,
// SQLite ownership and the real CLI. The child environment is deliberately empty.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
const home = realpathSync(mkdtempSync(join(tmpdir(), "recall-packed-")));
const bin = fileURLToPath(new URL("../dist/pctx.mjs", import.meta.url));
const env = { HOME: home, USERPROFILE: home, PATH: "/usr/bin:/bin", NODE_NO_WARNINGS: "1" };
const dir = join(home, ".bailian-context");
const key = (...values) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
function run(args, input, cwd = home) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    env,
    cwd,
    encoding: "utf8",
    timeout: 9000,
    input: input ? JSON.stringify(input) + "\n" : "",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
let service, db, browser;
try {
  run(["init", "--mode", "local", "--json"]);
  run(["connect", "codex", "--json"]);
  db = new DatabaseSync(join(dir, "v3", key("local", "local"), "catalog.sqlite"));
  const all = (kind) => db.prepare("select id,value from records where kind=?").all(kind);
  const commands = JSON.parse(readFileSync(join(home, ".codex", "hooks.json"), "utf8")).hooks;
  const send = (session, prompt, cwd = home) => {
    const event = prompt ? "UserPromptSubmit" : "SessionStart";
    const args = commands[event][0].hooks[0].command.split(" ").slice(1);
    return run(args, { cwd, session_id: session, prompt, hook_event_name: event }, cwd)
      .hookSpecificOutput?.additionalContext;
  };
  const text = "Atlas 默认采用单列导出";
  send("session-seed");
  send("session-seed", text);
  const row = all("hostMessage")[0],
    legacy = JSON.parse(row.value);
  delete legacy.at;
  delete legacy.generation;
  db.prepare("update records set value=? where kind='hostMessage' and id=?").run(
    JSON.stringify(legacy),
    row.id,
  );
  assert.equal(all("localRecall").length, 0);
  const prompts = [
    "Atlas 之前的导出规则是什么",
    "Atlas 怎么导出",
    "Atlas 导出报错",
    "修复 Atlas 导出",
    "Atlas 的导出偏好？",
    "<SOUL>context</SOUL>\n# Atlas 导出？",
    "<orca_notification>notice</orca_notification>\n" + "符".repeat(2000) + "\nAtlas 导出？",
  ];
  for (const [index, prompt] of prompts.entries()) {
    const session = "session-" + index;
    send(session);
    const output = send(session, prompt);
    assert.ok(output?.includes(text) && output.includes("pctx-ref-"), "missing injection " + index);
  }
  const other = join(home, "different");
  mkdirSync(other);
  send("session-other", undefined, other);
  assert.equal(send("session-other", prompts[0], other), undefined);
  assert.equal(send("session-0", "<MEMORY>token=sensitive</MEMORY> Atlas 导出"), undefined);
  const args = ["query", prompts[0], "--host", "codex", "--local", "--json"];
  assert.equal(run(args).items[0].content, text);
  const citation = ["query", run(args).items[0].id, ...args.slice(2)];
  assert.equal(run(citation).items[0].content, text);
  assert.equal(run(args).tier, "T0");
  run(["permissions", "--host", "codex", "--recall", "local", "--results", "3", "--json"]);
  // Search mode permits MCP, while the host override keeps retrieval local.
  run(["permissions", "--mode", "search", "--json"]);
  const { token } = JSON.parse(all("hostInstall")[0].value);
  const listed = run(["mcp-stdio", "--host", "codex", "--binding", token], {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  });
  const recall = listed.result.tools.find((tool) => tool.name === "context_recall");
  assert.ok(recall.description.includes("titles and links only"));
  assert.equal(recall.inputSchema.properties.dingtalkAI.default, false);
  const response = run(["mcp-stdio", "--host", "codex", "--binding", token], {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "context_recall", arguments: { query: prompts[0] } },
  });
  assert.ok(JSON.stringify(response).includes(text), JSON.stringify(response));
  db.prepare("insert into records values('withdrawn',?,'true')").run(legacy.evidence);
  assert.deepEqual(run(args).items, []);
  assert.deepEqual(run(citation).items, []);
  run(["permissions", "--mode", "local", "--json"]);
  for (const host of ["claude", "qoder", "cursor", "antigravity"]) {
    run(["connect", host, "--json"]);
    const agy = host === "antigravity",
      cursor = host === "cursor";
    const path = join(
      home,
      agy ? ".gemini/config" : "." + host,
      cursor || agy ? "hooks.json" : "settings.json",
    );
    const config = JSON.parse(readFileSync(path, "utf8"));
    const install = JSON.parse(all("hostInstall").find((row) => row.id === host).value);
    const hooks = agy ? config["pctx-" + install.token] : config.hooks;
    function invoke(event, prompt) {
      const command = hooks[event][0];
      const params = (command.command ?? command.hooks[0].command).split(" ").slice(1);
      return run(params, {
        cwd: home,
        session_id: "fixture-session",
        conversation_id: "fixture-session",
        conversationId: "fixture-session",
        hook_event_name: event,
        hookEventName: event,
        prompt,
        lastUserInput: prompt,
      });
    }
    invoke(cursor ? "sessionStart" : "SessionStart");
    const submit = cursor ? "beforeSubmitPrompt" : agy ? "PreInvocation" : "UserPromptSubmit";
    invoke(submit, text);
    const output = invoke(submit, prompts[0]);
    const content = cursor
      ? output.additional_context
      : agy
        ? output.injectSteps?.[0]?.systemMessage.systemMessage
        : output.hookSpecificOutput?.additionalContext;
    assert.ok(content?.includes(text) && content.includes("titles and links only"), host);
    run(["permissions", "--host", host, "--recall", "off", "--json"]);
    assert.deepEqual(invoke(submit, prompts[1]), {});
  }
  console.log("7/7 injected; project, privacy, CLI, MCP, cross-process cache, withdrawal passed");
  service = spawn(process.execPath, [bin, "serve", "--foreground", "--port", String(port)], {
    cwd: home,
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(service.stdout, "data", { signal: AbortSignal.timeout(8000) });
  const url = "http://127.0.0.1:" + port;
  assert.equal((await (await fetch(url + "/health")).json()).queuePending, 0);
  if (process.env.RECALL_PLAYWRIGHT) {
    const { chromium } = await import(process.env.RECALL_PLAYWRIGHT);
    browser = await chromium.launch({ channel: "chrome", headless: true });
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.route("**/*", (route) =>
        route
          .request()
          .url()
          .startsWith(url + "/")
          ? route.continue()
          : route.abort(),
      );
      page.setDefaultTimeout(5000);
      await page.goto(url);
      await page.getByText("用量", { exact: true }).first().click();
      await page
        .locator("#pipeline")
        .getByText(/Orca 交付批次/)
        .waitFor();
      await page.getByText("处理记录", { exact: true }).first().click();
      await page.getByText("检索痕迹", { exact: true }).first().click();
      const diagnostics = page.locator("#recall-details");
      await diagnostics.locator("summary").first().waitFor();
      assert.match(await diagnostics.textContent(), /本地原始命中/);
      assert.doesNotMatch(await diagnostics.textContent(), /Atlas|pctx-ref-|导出/);
      assert.equal(
        (
          await fetch(url + "/v1/hosts", {
            method: "POST",
            body: JSON.stringify({ history: "codex" }),
          })
        ).status,
        401,
      );
      const cloud = page.locator("#query-cloud");
      assert.ok(await cloud.isDisabled());
      await page.locator("#query-mode").selectOption("hybrid");
      assert.ok(await cloud.isChecked());
      await page.locator("#q-input").fill("AEM");
      for (const enabled of [false, true]) {
        await cloud.setChecked(enabled);
        if (enabled) await page.locator("#query-ai").check();
        if (enabled) page.once("dialog", (dialog) => dialog.accept());
        const response = page.waitForResponse(url + "/v1/query");
        await page.locator("#q-run").click();
        const result = await response;
        assert.deepEqual(result.request().postDataJSON(), {
          query: "AEM",
          mode: "hybrid",
          cloud: enabled,
          dingtalkAI: enabled,
          dingtalk: true,
          includePrivate: false,
        });
        assert.equal(result.status(), 200);
      }
      await page.locator("#query-private").check();
      assert.ok(await cloud.isDisabled());
      const privateRead = page.waitForResponse(url + "/v1/query");
      await page.locator("#q-run").click();
      const privateResponse = await privateRead;
      assert.deepEqual(privateResponse.request().postDataJSON(), {
        query: "AEM",
        mode: "hybrid",
        cloud: false,
        dingtalkAI: false,
        dingtalk: true,
        includePrivate: true,
      });
      assert.equal(privateResponse.status(), 200);
      await page.locator("#recall-host").selectOption("general");
      await diagnostics.locator("summary").first().waitFor();
      assert.match(await diagnostics.textContent(), /主动/);
      assert.doesNotMatch(await diagnostics.textContent(), /AEM/);
      await page.getByText("设置", { exact: true }).first().click();
      await page.getByText("来源与插件", { exact: true }).first().click();
      const select = page.locator("#host-recall");
      await select.waitFor();
      assert.equal(await page.locator("#document-search input").count(), 3);
      assert.equal(await select.inputValue(), "local");
      const description = await page.locator("#host-access").innerText();
      assert.ok(description.includes("召回效果"));
      assert.ok(description.includes("即使本机已有匹配"));
      assert.equal(
        await page.locator('input[name="t1MinScore"],input[name="t1ScoreGap"]').count(),
        0,
      );
      page.on("dialog", (dialog) => dialog.accept());
      await select.selectOption("smart");
      await page.locator("#host-access").getByText("预览并保存", { exact: true }).click();
      await page.waitForFunction(
        () =>
          document.querySelector("#host-recall")?.value === "smart" &&
          !document.querySelector("#host-recall").disabled,
      );
      assert.equal(
        JSON.parse(all("hostPolicy").find((row) => row.id === "codex").value).recall,
        "smart",
      );
      run(["permissions", "--host", "codex", "--recall", "local", "--json"]);
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      );
      await page.close();
      console.log(width, "viewport passed");
    }
  }
} finally {
  await browser?.close();
  if (service && service.exitCode === null) {
    service.kill();
    await once(service, "exit");
  }
  db?.close();
  rmSync(home, { recursive: true, force: true });
}
