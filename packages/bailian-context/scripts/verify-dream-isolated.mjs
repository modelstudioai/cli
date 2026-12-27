import { spawnSync, spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";

import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "pctx-accept-")),
  home = join(dir, "fixture");
const binary = resolve(process.argv[2] ?? "dist/pctx.mjs");
console.log("Synthetic test directory", dir);
const env = { HOME: dir, PATH: process.env.PATH, NODE_NO_WARNINGS: "1" };
const script =
  'globalThis.fetch=async(url,init)=>{const path=new URL(url).pathname;console.error("STUB",path); if(path.endsWith("completions"))return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify({scope:"default",until:Number.MAX_SAFE_INTEGER,conflicts:["synthetic"],conclusions:[]})}}]});throw Error("blocked");};';
const args = (argv) => [
  "--import",
  "data:text/javascript," + encodeURIComponent(script),
  binary,
  ...argv.split(" "),
  "--home",
  home,
  "--json",
];
function run(argv) {
  const result = spawnSync(process.execPath, args(argv), { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stderr.includes("completions"), "unexpected model call");
  return JSON.parse(result.stdout);
}

const cli = (argv, future = false) => {
  const params = args(argv).map((part) =>
    part === home ? join(dir, "race-data-" + process.pid) : part,
  );
  if (future)
    params[1] =
      "data:text/javascript," +
      encodeURIComponent(
        "const Base=Date;globalThis.Date=class extends Base{constructor(...args){super(...(args.length?args:[Base.now()+86400000]))} static now(){return Base.now()+86400000}};" +
          script,
      );
  return new Promise((resolve) => {
    const child = spawn(process.execPath, params, { env });
    child.stdin.end();
    let out = "",
      err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("close", (code) => {
      assert.equal(code, 0, err);
      resolve({ out, err, code });
    });
  });
};
for (const command of [
  "init --mode local",
  "setup --mode manual --api-key fixture --workspace-id sandbox --category-id category --index-id kb --agent-id agent",
  "dream enable-cloud --knowledge",
  "curate 【报表排版】排版使用双栏",
  "curate 【报表排版】确定两列布局",
])
  await cli(command);
const race = await Promise.all(
  ["hook stop", "dream --if-due", "dream"].map((command) => cli(command, true)),
);
const after = await cli("hook stop", true);
const result = JSON.parse((await cli("dream history", true)).out);
console.log(
  "calls",
  race
    .map((row) => row.err)
    .join("")
    .split("completions").length - 1,
  "windows",
  result.items.filter((row) => row.window).length,
  "runs",
  result.items.length,
  "after",
  after.err.includes("completions"),
);

assert.equal(
  race
    .map((row) => row.err)
    .join("")
    .split("completions").length - 1,
  1,
);
assert.equal(result.items.filter((row) => row.window).length, 1);
assert.equal(after.err.includes("completions"), false);
const conflict = result.items.flatMap((row) => row.steps).find((step) => step.requests);
assert.equal(conflict.outcome, "conflict");
assert.equal(conflict.sent, 2);
assert.doesNotMatch(JSON.stringify(conflict), /报表|fixture|synthetic|排版/);
run("init --mode local");
run(
  "setup --mode manual --api-key fixture --workspace-id sandbox --category-id category --index-id kb --agent-id agent",
);
run("dream enable-cloud --knowledge");
run("curate 关注事项：周三跟进版本验收 --self");
run("curate 兴趣：开源工具 --self");
run("curate 画像：偏好：简洁的技术说明 --self");
run("curate 技能：评审：核实回归结果 --self");
assert.equal(run("dream reviews").items.length, 4);
run("curate 【蓝鲸规范】导出材料使用单栏");
run("dream");
const handle = run("dream show --latest").items[0].steps.find(
  (step) => step.outcome === "single_evidence",
).materials[0];
assert.equal(run("privacy scopes").length, 5);
const fixturePath = join(home, "config.json");
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
delete fixture.dream.chatSince;
writeFileSync(fixturePath, JSON.stringify(fixture));
let approveGrant = false;
const server = spawn(process.execPath, args("serve --foreground --host 127.0.0.1 --port 0"), {
  env,
});
server.stderr.on("data", (data) => console.log(String(data).slice(-120)));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let chrome;
const errors = [];
try {
  const stdout = await Promise.race([once(server.stdout, "data"), delay(3000).then(() => [])]);
  const url = String(stdout[0]).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  if (!url) throw Error("No port " + String(stdout[0]));
  const health = await (await fetch(url + "/health")).json();
  assert.equal(health.ok, true);
  assert.equal(health.pid, server.pid);
  console.log("isolated", url, "healthy");
  const profile = mkdtempSync(join(dir, "chrome-"));
  chrome = spawn(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    [
      "--headless=new",
      "--disable-gpu",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-breakpad",
      "--no-proxy-server",
      "--disable-default-apps",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-extensions",
      "--disable-features=OptimizationHints,MediaRouter",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--user-data-dir=" + profile,
      "--remote-debugging-pipe",
      "about:blank",
    ],
    { env, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
  );
  chrome.stderr.resume();
  let buffer = Buffer.alloc(0),
    number = 0,
    sessionId;
  const pending = new Map();
  chrome.stdio[4].on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    let index;
    while ((index = buffer.indexOf(0)) >= 0) {
      const data = JSON.parse(buffer.subarray(0, index).toString());
      buffer = buffer.subarray(index + 1);
      if (data.id) {
        pending.get(data.id)?.(data);
        pending.delete(data.id);
      }
      if (data.method === "Runtime.exceptionThrown") errors.push(data.params.exceptionDetails.text);
      if (data.method === "Page.javascriptDialogOpening") {
        console.log("preview", data.params.message.slice(0, 80));
        void call("Page.handleJavaScriptDialog", {
          accept: approveGrant && data.params.message.includes("确认授权该来源从现在开始"),
        });
      }
    }
  });
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++number;
      const timer = setTimeout(() => reject(Error(method)), 18000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(Error(msg.error.message));
        else resolve(msg.result);
      });
      chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    });
  const { targetId } = await call("Target.createTarget", { url });
  sessionId = (await call("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await call("Page.enable");
  await call("Runtime.enable");
  const ui = async (expression) => {
    const resp = await call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (resp.exceptionDetails)
      throw Error(resp.exceptionDetails.exception?.description?.slice(0, 150));
    return resp.result.value;
  };
  assert.equal((await fetch(url)).status, 200);
  await delay(1500);
  assert.equal(await ui("document.querySelectorAll('nav button').length"), 5);
  const click = async (selector) => {
    await ui("document.querySelector(" + JSON.stringify(selector) + ").click()");
    await delay(300);
  };
  await click("nav button:nth-of-type(5)");
  for (const [width, height, theme, part, name] of [
    [1360, 960, "light", 4, "dream-desktop"],
    [393, 852, "dark", 6, "privacy-mobile"],
    [1360, 960, "dark", 3, "sources-desktop"],
    [393, 852, "light", 4, "dream-mobile"],
    [1360, 960, "light", 6, "privacy-desktop"],
  ]) {
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width < 500,
    });
    await ui(
      'document.querySelector("#theme").value="' +
        theme +
        '";document.querySelector("#theme").dispatchEvent(new Event("change"))',
    );
    await click("#sub button:nth-of-type(" + part + ")");
    if (part === 4) {
      await ui('document.querySelector("#review-console details")?.setAttribute("open","")');
      await ui(
        'document.querySelectorAll("#review-console [data-runs] details").forEach(node=>node.open=true)',
      );
      const trace = await ui('document.querySelector("#review-console [data-runs]").innerText');
      assert.ok(trace.includes(handle));
      assert.match(trace, /未送模/);
      assert.doesNotMatch(trace, /蓝鲸规范|fixture/);
    }
    if (part === 6) {
      await click("[data-mark]");
      await click("[data-save]");
      if (width < 500) await click("[data-records]");
      assert.match(await ui("document.querySelector('[data-meter]').innerText"), /隐私判断/);
    }
    if (part === 3 || part === 4) {
      assert.deepEqual(
        await ui(
          "Array.from(document.querySelectorAll('#policy-controls strong'), node=>node.textContent).slice(0,2)",
        ),
        ["钉钉群聊", "钉钉私聊"],
      );
      await ui("document.querySelector('#policy-controls').scrollIntoView()");
      await click("#policy-controls button");
      assert.match(
        await ui("document.querySelector('#policy-controls').innerText"),
        /Dream 生效方式/,
      );
    }
    await delay(180);
    const actual = await ui("document.documentElement.scrollWidth");
    assert.equal(actual, width);
    if (part === 4)
      assert.match(await ui("document.querySelector('#review-console').innerText"), /批准本地生效/);
    assert.equal(await ui("document.documentElement.dataset.theme"), theme);
    assert.deepEqual(errors, []);
    console.log(name, actual, height, theme);
    const screenshot = await call("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(dir, name + ".png"), Buffer.from(screenshot.data, "base64"));
  }
  const review = run("dream reviews").items.find((item) => item.kind === "profile");
  assert.equal(run("dream approve " + review.id + " --expires " + review.expires).state, "active");
  assert.equal(run("dream reviews").items.find((item) => item.kind === "profile").state, "active");
  assert.equal(run("privacy show").version, 0);
  await click("#sub button:nth-of-type(4)");
  const grantSelector = "#policy-controls .policy-row:first-of-type button:nth-of-type(2)";
  await click(grantSelector);
  assert.deepEqual(run("sources list").nightSince, {});
  approveGrant = true;
  await click(grantSelector);
  const saved = run("sources list");
  assert.deepEqual(Object.keys(saved.nightSince), ["dingtalk.group"]);
  await click("#sub button:nth-of-type(3)");
  assert.equal(
    await ui(
      "document.querySelectorAll('#policy-controls .policy-row:first-of-type button').length",
    ),
    1,
  );
  assert.deepEqual(run("privacy show").nightSince, saved.nightSince);
  console.log("Preview cancelled, group consent saved, CLI and Sources agree");
} finally {
  chrome?.kill("SIGTERM");
  server.kill("SIGTERM");
}
