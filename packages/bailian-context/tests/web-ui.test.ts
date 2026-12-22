import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { startDaemonServer, type RunningDaemon } from "../src/daemon/index.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { applySetupPatch, inspectSetupStatus } from "../src/adapters/bailian/cloud-init.ts";
import { renderLocalWebUi } from "../src/web-ui/index.ts";

it("labels saved archive modes and historical events without rewriting user content", () => {
  const html = renderLocalWebUi("2.18.2");
  expect(html).not.toMatch(/V3 处理|启用 V3|V3 任务|V3 不外发|选择 V3|百炼已连接/u);
  expect(html).toContain('["全部", "Dream", "归档处理", "同步"');
  expect(html).toContain("私密内容不会外发");
  const script = html.slice(
    html.indexOf("function recordTitle("),
    html.indexOf("async function timeline("),
  );
  const labels = new Script(script + "\n({archiveModeLabel, recordTitle})").runInNewContext({
    types: ["文档", "Dream", "归档处理", "同步"],
    operationName: (title: string) => title,
  });
  for (const [mode, title] of Object.entries({
    local: "仅本地",
    search: "云端检索",
    manual: "手动批准",
    auto: "自动归档",
  }))
    expect(labels.archiveModeLabel({ v3: true, mode })).toBe(title);
  for (const policy of [{}, { v3: false, mode: "auto" }, { v3: true, mode: "legacy" }])
    expect(labels.archiveModeLabel(policy)).toBe("请选择归档方式");
  expect(labels.recordTitle({ type: 2, title: "v3.archive" })).toBe("归档处理");
  expect(labels.recordTitle({ type: 3, docId: "example", title: "V3.设计" })).toBe("V3.设计");
});

describe("Phase 3 Local Web UI & Governance HTTP endpoints", () => {
  const dirs: string[] = [];
  const daemons: RunningDaemon[] = [];

  afterEach(async () => {
    for (const d of daemons.splice(0)) await d.stop();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("serves Local Web UI HTML (with embedded local token) and governance APIs", async () => {
    const home = mkdtempSync(join(tmpdir(), "pctx-webui-"));
    dirs.push(home);
    const bundle = createRuntimeBundle({ home });

    bundle.engine.stateStore.addInboxItem({
      id: "inbox_ui_1",
      createdAt: new Date().toISOString(),
      status: "pending",
      kind: "profile_update",
      scope: "default",
      title: "Add TypeScript preference",
      reason: "Derived from daily notes",
      trust: "dream",
      payload: { after: "- Always prefer strict TypeScript." },
    });

    const daemon = await startDaemonServer({
      engine: bundle.engine,
      version: "0.3.0-test",
      port: 0,
      authToken: "ui_token_abc",
      watchFiles: false,
      extensions: {
        permissions: async () => inspectSetupStatus(bundle.engine.stateStore).permissions,
        setupUpdate: async (patch) => applySetupPatch(bundle.engine.stateStore, patch),
        dream: (opts) => bundle.dream.run(opts),
        inboxList: async () => bundle.governance.listInbox(),
        inboxApprove: (id) => bundle.governance.approveInboxItem(id),
        inboxReject: (id) => bundle.governance.rejectInboxItem(id),
        pluginsList: async () => bundle.pluginHost.listPlugins(),
        pluginsReload: () => bundle.pluginHost.reload(),
        renderWebUi: (tok) => renderLocalWebUi("0.3.0-test", tok),
      },
    });
    daemons.push(daemon);

    // 1. Web UI HTML served at / with token embedded for same-origin apiFetch
    const htmlResp = await fetch(`${daemon.url}/`);
    expect(htmlResp.status).toBe(200);
    const html = await htmlResp.text();
    expect(html).toContain("bailian-context");
    expect(html).toContain("Inbox 审批台");
    expect(html).toContain("ui_token_abc");

    expect(html).toContain("初始化与权限");
    const permissions = daemon.url + "/v1/permissions";
    expect((await fetch(permissions)).status).toBe(401);
    const headers = { "x-pctx-token": "ui_token_abc", "content-type": "application/json" };
    const get = async () => await (await fetch(permissions, { headers })).json();
    expect(await get()).toMatchObject({ mode: "auto", v3: true, privateEgress: false });
    const post = (patch: object) =>
      fetch(permissions, { headers, method: "POST", body: JSON.stringify(patch) });
    expect((await post({ syncPrivate: true })).status).toBe(400);
    expect((await post({ dingtalk: "invalid" })).status).toBe(400);
    expect((await post({ dingtalk: "local" })).status).toBe(200);
    expect(await get()).toMatchObject({ mode: "auto", dingtalkPreference: "local" });
    expect((await post({ mode: "manual", defaultScope: "private" })).status).toBe(200);
    const changed = await get();
    expect(changed).toMatchObject({ mode: "manual", defaultScope: "private" });
    expect(JSON.stringify(changed)).not.toMatch(/apiKey|workspaceId|ui_token_abc/);
    await post({ mode: "auto", defaultScope: "default" });

    // 2. Inbox list & approve via HTTP (with x-pctx-token)
    expect((await fetch(daemon.url + "/v1/inbox")).status).toBe(401);
    expect((await fetch(daemon.url + "/v1/traces")).status).toBe(401);
    const inboxData = (await (await fetch(`${daemon.url}/v1/inbox`, { headers })).json()) as {
      items: Array<{ id: string; status: string }>;
    };
    expect(inboxData.items[0]?.id).toBe("inbox_ui_1");

    const unauthedApprove = await fetch(`${daemon.url}/v1/inbox/inbox_ui_1/approve`, {
      method: "POST",
    });
    expect(unauthedApprove.status).toBe(401);

    const approveResp = await fetch(`${daemon.url}/v1/inbox/inbox_ui_1/approve`, {
      method: "POST",
      headers: { "x-pctx-token": "ui_token_abc" },
    });
    expect(approveResp.status).toBe(200);
    expect(bundle.engine.mdStore.readProfile()).toContain("Always prefer strict TypeScript.");

    // 3. Plugins endpoint lists builtin:dingtalk-dws disabled by default
    const pluginsResp = (await (await fetch(`${daemon.url}/v1/plugins`)).json()) as {
      plugins: Array<{ id: string; enabled: boolean }>;
    };
    expect(pluginsResp.plugins.find((p) => p.id === "dingtalk-dws")?.enabled).toBe(false);

    // 4. Read-only Memories & Dream console tab: requires x-pctx-token, never exposes apiKey, and inspects cards + backlinks
    expect(html).toContain("记忆浏览 &amp; Dream");
    expect((await fetch(`${daemon.url}/v1/memories`)).status).toBe(401);

    const createdDoc = await bundle.engine.curate({
      kind: "wiki",
      title: "Gateway HMAC Spec",
      text: "Verify X-Signature before forwarding to [[Auth Service]].",
    });
    await bundle.engine.curate({
      text: "Implemented HMAC check in edge proxy.",
      kind: "daily",
    });

    const memListResp = await fetch(`${daemon.url}/v1/memories`, {
      headers: { "x-pctx-token": "ui_token_abc" },
    });
    expect(memListResp.status).toBe(200);
    const memList = (await memListResp.json()) as {
      profile: string;
      statusSummary: { cloudEnabled: boolean };
      documents: Array<{ id: string; title: string }>;
    };
    expect(memList.profile).toContain("Always prefer strict TypeScript.");
    expect(memList.documents.some((d) => d.id === createdDoc.id)).toBe(true);

    const memDetail = (await (
      await fetch(`${daemon.url}/v1/memories?id=${encodeURIComponent(createdDoc.id)}`, {
        headers: { "x-pctx-token": "ui_token_abc" },
      })
    ).json()) as { document: { title: string; body: string; outlinks: string[] } };
    expect(memDetail.document.title).toBe("Gateway HMAC Spec");
    expect(memDetail.document.outlinks).toContain("Auth Service");

    // 5. Trigger Dream dry-run from Web UI endpoint
    const dreamDry = (await (
      await fetch(`${daemon.url}/v1/dream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-pctx-token": "ui_token_abc",
        },
        body: JSON.stringify({ dryRun: true }),
      })
    ).json()) as { dryRun: boolean; scannedDailyFiles: string[] };
    expect(dreamDry.dryRun).toBe(true);
    expect(dreamDry.scannedDailyFiles.length).toBe(1);
  });
});
