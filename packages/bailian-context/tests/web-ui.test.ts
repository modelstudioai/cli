import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startDaemonServer, type RunningDaemon } from "../src/daemon/index.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { renderLocalWebUi } from "../src/web-ui/index.ts";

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

    // 2. Inbox list & approve via HTTP (with x-pctx-token)
    const inboxData = (await (await fetch(`${daemon.url}/v1/inbox`)).json()) as {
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
  });
});
