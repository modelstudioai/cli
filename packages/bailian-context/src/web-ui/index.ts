export function renderLocalWebUi(version: string, authToken = ""): string {
  const safeTokenJson = JSON.stringify(authToken);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>bailian-context (pctx) Console</title>
<style>
  :root {
    --bg: #f8fafc; --fg: #0f172a; --card: #ffffff; --muted: #64748b;
    --border: #e2e8f0; --accent: #2563eb; --ok: #059669; --warn: #d97706; --err: #dc2626;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b1120; --fg: #f1f5f9; --card: #111827; --muted: #94a3b8;
      --border: #1e293b; --accent: #3b82f6; --ok: #10b981; --warn: #f59e0b; --err: #ef4444;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: var(--bg); color: var(--fg); font-size: 14px; }
  header { display: flex; align-items: center; justify-content: space-between; padding: 14px 24px; background: var(--card); border-bottom: 1px solid var(--border); }
  header h1 { margin: 0; font-size: 16px; }
  .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); }
  .badge.ok { color: var(--ok); border-color: var(--ok); }
  .badge.warn { color: var(--warn); border-color: var(--warn); }
  .badge.err { color: var(--err); border-color: var(--err); }
  nav { display: flex; gap: 8px; padding: 12px 24px 0; }
  nav button { border: 1px solid var(--border); background: var(--card); color: var(--fg); padding: 7px 14px; border-radius: 8px; cursor: pointer; font-weight: 600; }
  nav button.active { background: var(--accent); color: #fff; border-color: var(--accent); }
  main { padding: 16px 24px 32px; max-width: 1100px; }
  .panel { display: none; }
  .panel.active { display: block; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; margin-bottom: 12px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .btn { border: 1px solid var(--border); background: var(--card); color: var(--fg); padding: 5px 12px; border-radius: 6px; cursor: pointer; font-size: 12.5px; font-weight: 600; }
  .btn.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
  .btn.danger { color: var(--err); border-color: var(--err); }
  pre { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 10px; overflow-x: auto; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { text-align: left; padding: 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); }
  input[type="text"], select { padding: 7px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--fg); }
  input[type="text"] { min-width: 280px; }
</style>
</head>
<body>
<header>
  <h1>bailian-context (<code>pctx</code>) Local Governance Console</h1>
  <div id="health-status" class="badge">v${version} · loading...</div>
</header>
<nav>
  <button class="active" data-tab="inbox">Inbox 审批台</button>
  <button data-tab="traces">Context Trace &amp; 检索调试</button>
  <button data-tab="plugins">可插拔插件 (Plugins)</button>
  <button data-tab="logs">系统日志 (Logs)</button>
</nav>
<main>
  <section id="tab-inbox" class="panel active"><div id="inbox-list">Loading...</div></section>
  <section id="tab-traces" class="panel">
    <div class="card">
      <div class="row">
        <input id="q-input" type="text" placeholder="输入测试查询，观察 Tier 0/1/2 命中与裁剪..." />
        <button class="btn primary" id="q-run">运行检索</button>
      </div>
      <pre id="q-result" style="display:none;margin-top:10px;"></pre>
    </div>
    <div class="card">
      <table><thead><tr><th>时间</th><th>类型</th><th>Tier</th><th>Query</th><th>命中</th><th>来源</th><th>耗时</th><th>~Tokens</th></tr></thead>
      <tbody id="trace-rows"></tbody></table>
    </div>
  </section>
  <section id="tab-plugins" class="panel">
    <div class="row" style="margin-bottom:10px;">
      <span style="color:var(--muted)">核心零办公依赖；按需热插拔外部 Source Plugins</span>
      <button class="btn" id="reload-plugins">热重载插件</button>
    </div>
    <div id="plugin-list">Loading...</div>
  </section>
  <section id="tab-logs" class="panel">
    <div class="card">
      <div class="row">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <label>级别
            <select id="log-level">
              <option value="">全部 (All)</option>
              <option value="info">INFO+</option>
              <option value="warn">WARN+</option>
              <option value="error">ERROR</option>
            </select>
          </label>
          <label>模块
            <select id="log-module">
              <option value="">全部模块</option>
              <option value="bailian">bailian</option>
              <option value="engine">engine</option>
              <option value="dream">dream</option>
              <option value="governance">governance</option>
              <option value="plugin">plugin</option>
              <option value="daemon">daemon</option>
            </select>
          </label>
          <span id="log-storage" class="badge">计算占用中...</span>
        </div>
        <div style="display:flex;gap:8px;">
          <button class="btn" id="refresh-logs">刷新日志</button>
          <button class="btn danger" id="clean-logs">清空运行日志</button>
        </div>
      </div>
    </div>
    <div class="card">
      <table>
        <thead><tr><th>时间</th><th>级别</th><th>模块</th><th>事件</th><th>详情</th><th>耗时</th><th>ReqID</th></tr></thead>
        <tbody id="log-rows"></tbody>
      </table>
    </div>
  </section>
</main>
<script>
const PCTX_TOKEN = ${safeTokenJson};
function apiFetch(path, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (PCTX_TOKEN) headers["x-pctx-token"] = PCTX_TOKEN;
  return fetch(path, Object.assign({}, opts, { headers }));
}
function esc(s){return String(s??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));}
async function refreshHealth(){
  const h = await apiFetch("/health").then(r=>r.json());
  const el = document.getElementById("health-status");
  el.textContent = "v"+h.version+" · pid="+h.pid+" · docs="+h.docCount+" · queue="+h.queuePending;
  el.className = "badge ok";
}
async function refreshInbox(){
  const data = await apiFetch("/v1/inbox").then(r=>r.json());
  const items = (data.items||[]).filter(i=>i.status==="pending");
  const root = document.getElementById("inbox-list");
  if(!items.length){ root.innerHTML = '<div class="card">暂无待审批提案。</div>'; return; }
  root.innerHTML = items.map(i=>\`
    <div class="card">
      <div class="row">
        <div><strong>\${esc(i.title)}</strong> <span class="badge">\${esc(i.kind)} / \${esc(i.scope)} / \${esc(i.trust)}</span></div>
        <div>
          <button class="btn primary" onclick="decideInbox('\${esc(i.id)}','approve')">批准</button>
          <button class="btn danger" onclick="decideInbox('\${esc(i.id)}','reject')">拒绝</button>
        </div>
      </div>
      <p style="color:var(--muted);margin:6px 0;">\${esc(i.reason)}</p>
      \${i.payload?.after ? '<pre>'+esc(i.payload.after)+'</pre>' : ''}
    </div>\`).join("");
}
window.decideInbox = async (id, action) => {
  await apiFetch("/v1/inbox/"+encodeURIComponent(id)+"/"+action, { method: "POST" });
  await refreshInbox();
  await refreshHealth();
};
async function refreshTraces(){
  const data = await apiFetch("/v1/traces?limit=40").then(r=>r.json());
  const tbody = document.getElementById("trace-rows");
  tbody.innerHTML = (data.traces||[]).map(t=>\`<tr>
    <td>\${esc((t.timestamp||"").slice(11,19))}</td>
    <td>\${esc(t.kind)}</td>
    <td><span class="badge">\${esc(t.tier)}</span></td>
    <td>\${esc(t.query||t.note||"-")}</td>
    <td>\${esc(t.hitCount)}</td>
    <td>\${esc((t.sources||[]).join(", "))}</td>
    <td>\${esc(t.latencyMs)}ms</td>
    <td>\${esc(t.approxTokens)}</td>
  </tr>\`).join("");
}
async function refreshPlugins(){
  const data = await apiFetch("/v1/plugins").then(r=>r.json());
  const root = document.getElementById("plugin-list");
  root.innerHTML = (data.plugins||[]).map(p=>\`
    <div class="card">
      <div class="row">
        <div>
          <strong>\${esc(p.id)}</strong>
          <span class="badge \${p.status==='running'?'ok':p.status==='degraded'?'warn':''}">\${esc(p.status)}</span>
          <span class="badge">scope: \${esc(p.scope)}</span>
          <span class="badge">\${esc(p.source)}</span>
        </div>
        <div>
          \${p.enabled
            ? '<button class="btn danger" onclick="togglePlugin(\\''+esc(p.id)+'\\',false)">停用 (拔出)</button>'
            : '<button class="btn primary" onclick="togglePlugin(\\''+esc(p.id)+'\\',true)">启用 (插入)</button>'}
        </div>
      </div>
      <div style="margin-top:6px;color:var(--muted);font-size:12px;">
        Schemes: \${esc((p.schemes||[]).join(", ")||"(none)")} · Dirty buckets: \${esc((p.dirtyBuckets||[]).join(", ")||"(none)")}
        \${p.reason ? ' · Note: '+esc(p.reason) : ''}
      </div>
    </div>\`).join("");
}
window.togglePlugin = async (id, enable) => {
  const res = await apiFetch("/v1/plugins/"+encodeURIComponent(id)+"/"+(enable?"enable":"disable"), { method: "POST" });
  if(!res.ok){ const e = await res.json(); alert(e.error?.message||"Operation failed"); }
  await refreshPlugins();
  await refreshHealth();
};
document.getElementById("reload-plugins").onclick = async () => {
  await apiFetch("/v1/plugins/reload", { method: "POST" });
  await refreshPlugins();
};
document.getElementById("q-run").onclick = async () => {
  const q = document.getElementById("q-input").value.trim();
  if(!q) return;
  const res = await apiFetch("/v1/query", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({query:q, mode:"hybrid"}) }).then(r=>r.json());
  const pre = document.getElementById("q-result");
  pre.style.display = "block";
  pre.textContent = JSON.stringify(res, null, 2);
  await refreshTraces();
};
function fmtBytes(b){
  const n = Number(b || 0);
  if (n <= 0) return "0 B";
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(2) + " MB";
}
async function refreshLogs(){
  const level = document.getElementById("log-level").value;
  const mod = document.getElementById("log-module").value;
  const qs = new URLSearchParams({ limit: "80" });
  if (level) qs.set("level", level);
  if (mod) qs.set("module", mod);
  const data = await apiFetch("/v1/logs?" + qs.toString()).then(r=>r.json());
  if (data.storage) {
    const s = data.storage;
    document.getElementById("log-storage").textContent =
      "占用: " + fmtBytes(s.appLogBytes + s.daemonLogBytes) + " 日志 / " + fmtBytes(s.traceBytes) + " Trace (上限 50 MB)";
  }
  const tbody = document.getElementById("log-rows");
  const rows = (data.logs || []).slice().reverse();
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="color:var(--muted)">暂无匹配的运行日志。</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(l => {
    const cls = l.level === "error" ? "err" : l.level === "warn" ? "warn" : l.level === "info" ? "ok" : "";
    const metaText = l.meta ? " " + JSON.stringify(l.meta) : "";
    return \`<tr>
      <td style="white-space:nowrap">\${esc((l.ts||"").slice(11,19))}</td>
      <td><span class="badge \${cls}">\${esc((l.level||"").toUpperCase())}</span></td>
      <td><code>\${esc(l.module)}</code></td>
      <td><code>\${esc(l.event)}</code></td>
      <td>\${esc(l.message)}<span style="color:var(--muted);font-size:11.5px">\${esc(metaText)}</span></td>
      <td>\${l.durationMs !== undefined ? esc(Math.round(l.durationMs)) + "ms" : "-"}</td>
      <td><code>\${esc(l.requestId || "-")}</code></td>
    </tr>\`;
  }).join("");
}
document.getElementById("refresh-logs").onclick = refreshLogs;
document.getElementById("clean-logs").onclick = async () => {
  if (!confirm("确认清空全部运行日志（app-*.jsonl 与 daemon.log，不影响任何记忆数据）？")) return;
  await apiFetch("/v1/logs/clean", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keepDays: 0, includeTraces: false }),
  });
  await refreshLogs();
};
document.getElementById("log-level").onchange = refreshLogs;
document.getElementById("log-module").onchange = refreshLogs;
document.querySelectorAll("nav button").forEach(btn=>{
  btn.onclick = () => {
    document.querySelectorAll("nav button").forEach(b=>b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach(p=>p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById("tab-"+btn.dataset.tab).classList.add("active");
    if (btn.dataset.tab === "logs") refreshLogs();
  };
});
Promise.all([refreshHealth(), refreshInbox(), refreshTraces(), refreshPlugins(), refreshLogs()]);
</script>
</body>
</html>`;
}
