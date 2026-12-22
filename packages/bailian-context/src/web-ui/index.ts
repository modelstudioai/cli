import { workspace } from "./workspace.ts";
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
  nav { display: flex; flex-wrap:wrap; gap: 8px; padding: 12px 24px 0; }
  #usage-form { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(min(175px,100%),1fr)); align-items:end; }
  #usage-form label { display:grid; gap:5px; color:var(--muted);font-size:12px; }
  #usage-form input,#usage-form select { width:100%;min-width:0;height:34px;border-radius:6px;background:var(--card);color:var(--fg);border:1px solid var(--border);padding:6px; }
  #usage-form .btn {height:34px;}
  #tab-usage td {white-space:nowrap;font-variant-numeric:tabular-nums;}
  #usage-stats {line-height:1.8;}
  #usage-detail:empty {display:none;}
  #tab-permissions {max-width:850px;line-height:1.65;}
  #tab-permissions h2 {font-size:17px;margin:0 0 8px;}
  #tab-permissions p {margin:6px 0 12px;color:var(--muted);}
  #tab-permissions button {padding:8px 12px;}
  #tab-permissions button:disabled {opacity:.55;cursor:default;}
  #perm-options {display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(min(290px,100%),1fr));margin:12px 0;}
  #perm-options label {border:1px solid var(--border);padding:12px;border-radius:8px;cursor:pointer;}
  #perm-options label:has(:checked){border-color:var(--accent);background:color-mix(in srgb,var(--accent) 6%,var(--card));}
  #perm-options small {display:block;margin:6px 0 0 24px;color:var(--muted);font-size:13px;}
  #perm-feedback {display:block;overflow-wrap:anywhere;}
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
  .mem-grid { display: grid; grid-template-columns: 340px 1fr; gap: 12px; align-items: start; }
  @media (max-width: 820px) { .mem-grid { grid-template-columns: 1fr; } }
  .mem-list { max-height: 620px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
  .mem-item { border: 1px solid var(--border); background: var(--card); border-radius: 8px; padding: 10px 12px; cursor: pointer; text-align: left; }
  .mem-item:hover { border-color: var(--accent); }
  .mem-item.active { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
</style>
</head>
<body>
<header>
  <h1>bailian-context (<code>pctx</code>) Local Governance Console</h1>
  <div id="health-status" class="badge">v${version} · loading...</div>
</header>
<nav>
  <button class="active" data-tab="inbox">Inbox 审批台</button>
  <button data-tab="memories">记忆浏览 &amp; Dream</button>
  <button data-tab="traces">Context Trace &amp; 检索调试</button>
  <button data-tab="plugins">可插拔插件 (Plugins)</button>
  <button data-tab="logs">系统日志 (Logs)</button>
  <button data-tab="usage">用量 Usage</button>
  <button data-tab="permissions">初始化与权限</button>
</nav>
<main>
  <section id="tab-inbox" class="panel active"><div id="inbox-list">Loading...</div></section>
  <section id="tab-memories" class="panel">
    <div class="card">
      <div class="row">
        <div id="mem-status-bar" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="badge">加载状态中...</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn" id="dream-dry-btn">Dream 预览 (Dry-Run)</button>
          <button class="btn primary" id="dream-run-btn">立即执行 Dream</button>
        </div>
      </div>
      <pre id="dream-output" style="display:none;margin-top:10px;margin-bottom:0;"></pre>
    </div>
    <div class="card">
      <div class="row">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <label>类型
            <select id="mem-kind">
              <option value="">全部卡片</option>
              <option value="__hot__">Profile &amp; Active (热层)</option>
              <option value="wiki">wiki (知识)</option>
              <option value="procedure">procedure (流程)</option>
              <option value="personal">personal (个人)</option>
              <option value="skill">skill (技能)</option>
              <option value="daily">daily (日常流水)</option>
            </select>
          </label>
          <label>作用域
            <select id="mem-scope">
              <option value="">全部</option>
              <option value="default">default</option>
              <option value="private">private</option>
            </select>
          </label>
          <label style="display:flex;align-items:center;gap:4px;cursor:pointer;">
            <input type="checkbox" id="mem-superseded" /> 显示已失效历史
          </label>
        </div>
        <button class="btn" id="refresh-memories">刷新记忆</button>
      </div>
    </div>
    <div class="mem-grid">
      <div id="mem-list" class="mem-list"></div>
      <div id="mem-detail" class="card" style="margin-bottom:0;min-height:260px;">
        <span style="color:var(--muted)">选择左侧记忆卡片或热层文件查看只读 Markdown 正文与双链关系（如需编辑请直接在本地编辑器修改对应 .md 文件）。</span>
      </div>
    </div>
  </section>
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
  <section id="tab-usage" class="panel">
    <div class="card">
      <h2>用量与调用明细</h2>
      <p>仅统计 pctx 发起的调用，含后台任务。查询本页不计入用量。未知 token 不按零计算。</p>
      <form id="usage-form">
        <label>类别 <select name="kind"><option value="all">全部</option><option value="model">模型</option><option value="memory">记忆</option><option value="knowledge">知识库</option><option value="decision">规则</option></select></label>
        <label>起始 <input name="from" type="date"></label>
        <label>截止（不含） <input name="to" type="date"></label>
        <label>时区 <input name="tz" value="Asia/Shanghai"></label>
        <label>模型 <input name="model" placeholder="qwen-plus"></label>
        <label>视图 <select name="view"><option value="">默认</option><option value="command">命令</option><option value="attempt">单次发送</option></select></label>
        <label>操作 <input name="operation" placeholder="search"></label>
        <label>命令 <input name="command" placeholder="pctx.kb.sync"></label>
        <label>用途 <select name="purpose"><option value="">全部</option><option>split</option><option>route</option><option>synthesis</option></select></label>
        <button class="btn primary">查询</button>
      </form>
      <p id="usage-stats" role="status"></p>
      <div style="overflow:auto"><table><thead><tr><th>时间</th><th>操作</th><th>模型</th><th>状态</th><th>发送</th><th>已知 token</th><th>详情</th></tr></thead><tbody id="usage-rows"></tbody></table></div>
      <button id="usage-next" class="btn" disabled>下一页</button>
      <pre id="usage-detail" style="white-space:pre-wrap"></pre>
    </div>
  </section>
  <section id="tab-permissions" class="panel">
    <form id="perm-form" class="card">
      <h2>选择归档方式</h2>
      <p id="perm-current">正在读取本机配置…</p>
      <div id="perm-options">
        <label><input type="radio" name="mode" value="local"> 仅本地<small>本地记录、检索和日记治理，关闭百炼。</small></label>
        <label><input type="radio" name="mode" value="search"> 云端检索<small>允许发送普通检索词，不自动提交日记。</small></label>
        <label><input type="radio" name="mode" value="manual"> 手动批准<small>按次授权模型处理文件，确认候选后写库。</small></label>
        <label><input type="radio" name="mode" value="auto"> 自动归档 · 新用户默认<small>新普通日记可发给模型并按结果写库，可能产生费用。个人记忆需确认本人身份。</small></label>
      </div>
      <label>钉钉归档 <select name="dingtalk"><option value="auto">跟随自动归档</option><option value="local">仅本地</option></select></label>
      <p>开启插件并使用自动模式时，新群消息及关联文档和纪要的合格正文可发送给百炼，可能产生费用。私聊和历史记录不自动上传。</p>
      <div class="row"><label>默认记录范围 <select name="defaultScope"><option value="default">普通</option><option value="private">私密</option></select></label><button id="perm-save" class="btn primary" disabled>保存权限</button></div>
      <p>V3 将 private 内容留在本机。未标记的私人话题可能被当作普通内容。默认私密时，无权访问私密范围的宿主需明确指定普通范围。</p>
    </form>
    <div class="card">
      <h2>关联百炼资源</h2>
      <p id="perm-resources"></p>
      <p>使用当前配置的凭据与业务空间，创建或复用 Memory 和知识库。已有资源可用 pctx setup 绑定。只看本页不会调用云服务。</p>
      <button id="perm-init" type="button" class="btn" disabled>初始化云资源</button>
      <div id="hosts"></div>
    </div>
    <div class="card"><h2>钉钉与 Dream</h2><p id="perm-sources"></p><p>在插件页管理钉钉采集。钉钉私聊属于会话类型，当前私聊内容仅保存在本地。用 pctx dream status 查看归纳状态。</p></div>
    <output id="perm-feedback" role="status"></output>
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
let cachedMemoriesOverview = null;
let selectedMemKey = "__profile__";
async function refreshMemories(){
  const kindVal = document.getElementById("mem-kind").value;
  const scopeVal = document.getElementById("mem-scope").value;
  const incSup = document.getElementById("mem-superseded").checked;
  const qs = new URLSearchParams();
  if (kindVal && kindVal !== "__hot__") qs.set("kind", kindVal);
  if (scopeVal) qs.set("scope", scopeVal);
  if (incSup) qs.set("includeSuperseded", "true");
  const data = await apiFetch("/v1/memories" + (qs.toString() ? "?" + qs.toString() : "")).then(r=>r.json());
  cachedMemoriesOverview = data;

  const st = data.statusSummary || {};
  const cloudBadge = st.cloudEnabled
    ? \`<span class="badge ok">百炼云端已启用 (Memory:\${st.memoryConfigured?"✓":"-"} / KB:\${st.knowledgeConfigured?"✓":"-"} · KB文档:\${esc(data.kbDocsCount||0)})</span>\`
    : '<span class="badge">纯本地模式 (Local-Only)</span>';
  const privBadge = \`<span class="badge \${st.syncPrivate||st.dreamIncludePrivate?"warn":""}">private: \${st.syncPrivate?"上云同步":"仅本地"} / Dream:\${st.dreamIncludePrivate?"含private":"剥离private"}</span>\`;
  const cpText = data.dreamCheckpoint ? data.dreamCheckpoint.slice(0,19).replace("T"," ") : "尚未执行";
  const topics = (data.interests?.topics || []).slice(0, 6);
  document.getElementById("mem-status-bar").innerHTML =
    cloudBadge + privBadge +
    \`<span class="badge">Dream水位线: \${esc(cpText)} (\${esc(st.dreamCron||"0 23 * * *")})</span>\` +
    (topics.length ? \`<span class="badge">关注主题: \${esc(topics.join(", "))}</span>\` : "");

  const listEl = document.getElementById("mem-list");
  const hotCards = (!kindVal || kindVal === "__hot__") ? [
    { key: "__profile__", title: "profile.md (长期画像)", badge: "hot / profile", summary: (data.profile || "").slice(0, 80) },
    { key: "__active__", title: "active.md (近期活跃信号)", badge: "hot / active", summary: (data.active || "").slice(0, 80) },
  ] : [];
  const docCards = kindVal === "__hot__" ? [] : (data.documents || []).map(d => ({
    key: d.id,
    title: d.title || d.relPath,
    badge: \`\${d.kind} / \${d.scope}\${d.cloudSynced ? " · ☁️" : ""}\${d.valid_until ? " · 已失效" : ""}\`,
    summary: d.summary || d.relPath,
    relPath: d.relPath,
    hits: d.hits || 0,
  }));
  const allCards = [...hotCards, ...docCards];
  if (!allCards.length) {
    listEl.innerHTML = '<div class="card">暂无匹配的记忆卡片。</div>';
    document.getElementById("mem-detail").innerHTML = '<span style="color:var(--muted)">暂无内容。</span>';
    return;
  }
  if (!allCards.some(c => c.key === selectedMemKey)) {
    selectedMemKey = allCards[0].key;
  }
  listEl.innerHTML = allCards.map(c => \`
    <div class="mem-item \${c.key === selectedMemKey ? "active" : ""}" onclick="selectMemoryCard('\${esc(c.key)}')">
      <div class="row">
        <strong style="font-size:13px">\${esc(c.title)}</strong>
        <span class="badge">\${esc(c.badge)}</span>
      </div>
      <div style="color:var(--muted);font-size:12px;margin-top:4px;">\${esc(c.summary || "-")}</div>
      \${c.relPath ? \`<div style="color:var(--muted);font-size:11px;margin-top:3px;"><code>\${esc(c.relPath)}</code> · 命中 \${esc(c.hits)} 次</div>\` : ""}
    </div>\`).join("");
  await renderSelectedMemory(selectedMemKey);
}
window.selectMemoryCard = async (key) => {
  selectedMemKey = key;
  document.querySelectorAll(".mem-item").forEach(el => el.classList.remove("active"));
  await refreshMemories();
};
async function renderSelectedMemory(key){
  const box = document.getElementById("mem-detail");
  if (!cachedMemoriesOverview) return;
  if (key === "__profile__") {
    box.innerHTML = \`<div class="row"><strong>profile.md</strong><span class="badge">~/.bailian-context/profile.md</span></div><pre style="margin-top:10px;white-space:pre-wrap">\${esc(cachedMemoriesOverview.profile || "(empty)")}</pre>\`;
    return;
  }
  if (key === "__active__") {
    box.innerHTML = \`<div class="row"><strong>active.md</strong><span class="badge">~/.bailian-context/active.md</span></div><pre style="margin-top:10px;white-space:pre-wrap">\${esc(cachedMemoriesOverview.active || "(empty)")}</pre>\`;
    return;
  }
  const resp = await apiFetch("/v1/memories?id=" + encodeURIComponent(key)).then(r=>r.json());
  const doc = resp.document;
  if (!doc) {
    box.innerHTML = '<span style="color:var(--muted)">未找到该记忆文档。</span>';
    return;
  }
  const linksHtml = \`<div style="color:var(--muted);font-size:12px;margin-top:6px;">
    路径: <code>\${esc(doc.relPath)}</code> · ID: <code>\${esc(doc.id)}</code>
    \${doc.frontmatter?.source ? " · 来源: <code>" + esc(doc.frontmatter.source) + "</code>" : ""}
    \${doc.frontmatter?.cloud_node_id ? " · 云端节点: <code>" + esc(doc.frontmatter.cloud_node_id) + "</code>" : ""}
    <br/>出链 (Outlinks): \${esc((doc.outlinks||[]).join(", ") || "(无)")} · 入链 (Backlinks): \${esc((doc.inlinks||[]).join(", ") || "(无)")}
  </div>\`;
  box.innerHTML = \`
    <div class="row">
      <strong>\${esc(doc.title)}</strong>
      <div>
        <span class="badge">\${esc(doc.kind)} / \${esc(doc.scope)}</span>
        \${doc.frontmatter?.valid_until ? '<span class="badge warn">已失效: '+esc(doc.frontmatter.valid_until.slice(0,10))+'</span>' : '<span class="badge ok">生效中</span>'}
      </div>
    </div>
    \${linksHtml}
    <pre style="margin-top:10px;white-space:pre-wrap">\${esc(doc.body || "(empty)")}</pre>\`;
}
async function triggerDreamFromUi(dryRun){
  const out = document.getElementById("dream-output");
  out.style.display = "block";
  out.textContent = dryRun ? "正在执行 Auto Dream 预览 (不改磁盘)..." : "正在执行 Auto Dream 蒸馏...";
  const res = await apiFetch("/v1/dream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dryRun }),
  }).then(r=>r.json());
  out.textContent = JSON.stringify(res, null, 2);
  await Promise.all([refreshMemories(), refreshInbox(), refreshHealth(), refreshTraces()]);
}
document.getElementById("dream-dry-btn").onclick = () => triggerDreamFromUi(true);
document.getElementById("dream-run-btn").onclick = () => triggerDreamFromUi(false);
document.getElementById("refresh-memories").onclick = refreshMemories;
document.getElementById("mem-kind").onchange = refreshMemories;
document.getElementById("mem-scope").onchange = refreshMemories;
document.getElementById("mem-superseded").onchange = refreshMemories;
const usageForm=document.getElementById("usage-form"),usageNext=document.getElementById("usage-next");
let usageGeneration=0;
usageForm.elements.kind.onchange=()=>{
 usageForm.elements.operation.value="";usageForm.elements.command.value="";usageForm.elements.view.value="";
 if(usageForm.elements.kind.value!=="model"){
  usageForm.elements.model.value="";
  usageForm.elements.purpose.value="";
 }
};
usageForm.oninput=()=>{usageGeneration++;usageNext.disabled=true;document.getElementById("usage-detail").textContent="";document.getElementById("usage-rows").replaceChildren();};
async function usageRefresh(cursor){
 const generation=++usageGeneration;
 const params=new URLSearchParams();
 if(cursor)params.set("cursor",cursor);
 else {
  if(usageForm.elements.model.value||usageForm.elements.purpose.value)usageForm.elements.kind.value="model";
  for(const [name,value] of new FormData(usageForm))if(value)params.set(name,value);
  params.set("limit","20");
 }
 const rows=document.getElementById("usage-rows"),status=document.getElementById("usage-stats"),detail=document.getElementById("usage-detail");
 rows.replaceChildren();detail.textContent="";usageNext.disabled=true;
 try {
  if(!cursor){
   const initial=await apiFetch("/v1/usage/summary?"+params);
   if(!initial.ok)throw Error();
   const overview=await initial.json();
   if(generation!==usageGeneration)return;
   if(!overview.detail){
     status.textContent="pctx · 汇总权限 · "+overview.matched+" 项 · "+overview.summary.attempts+" 次发送";
     detail.textContent=JSON.stringify({summary:overview.summary,groups:overview.groups},null,2);
     return;
   }
   params.set("snapshot",overview.snapshot);
   for(const name of ["from","to","tz"])params.delete(name);
  }
  const response=await apiFetch("/v1/usage/events?"+params);
  if(!response.ok)throw Error();
  const data=await response.json();
  if(generation!==usageGeneration)return;
  const stats=data.summary;
  status.textContent="pctx · "+data.window.tz+" · "+data.matched+" 项 · "+stats.attempts+" 次发送 · 已知输入 / 输出 / 总量 "+["input","output","total"].map(field=>stats.known[field].sum??"未知").join(" / ")+" · 缺总量 "+stats.known.total.missing;
  for(const item of data.items){
   const row=rows.insertRow();
   const stamp=new Date(item.startedAt).toLocaleString("zh-CN",{timeZone:data.window.tz,hour12:false});
   const totals=item.attempts.map(attempt=>attempt.tokens?.total).filter(total=>total!=null);
   const known=totals.length?totals.reduce((sum,total)=>sum+total,0):item.kind==="model"?"未知":"—";
   for(const value of [stamp,item.command&&data.view==="command"?item.command:item.operation,item.model||item.requested||"—",item.status,item.attempts.length,known])row.insertCell().textContent=value;
   const button=document.createElement("button");button.textContent="展开";row.insertCell().append(button);
   button.onclick=async()=>{
    const query=new URLSearchParams({snapshot:data.snapshot,kind:item.kind,view:data.view});
    const result=await apiFetch("/v1/usage/events/"+encodeURIComponent(item.id)+"?"+query);
    const payload=await result.json();
    if(generation===usageGeneration)detail.textContent=result.ok?JSON.stringify({item:payload.items[0],trace:payload.trace},null,2):"读取权限或快照已失效";
   };
  }
  usageNext.disabled=!data.nextCursor;usageNext.onclick=()=>usageRefresh(data.nextCursor);
 }catch{if(generation===usageGeneration)status.textContent="查询失败，请检查权限、日期和时区";}
}
const perm=id=>document.getElementById("perm-"+id);
let permState,permBusy=false;
${workspace}
async function permissions(path="/v1/permissions",payload){
  if(permBusy)return;
  permBusy=true;
  perm("init").disabled=perm("save").disabled=true;
  perm("feedback").textContent=payload?"正在保存…":"";
  try {
    if(payload){
      const response=await apiFetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      if(!response.ok)throw Error();
      perm("feedback").textContent="已保存。请重启 pctx 后台加载新设置。";
    }
    const result=await apiFetch("/v1/permissions");
    if(!result.ok)throw Error();
    const v=permState=await result.json();
    hostPanel();
    const state=flag=>flag?"已配置":"待配置";
    perm("current").textContent=(v.v3?"V3":"旧版 · 选择模式后启用 V3")+" · 百炼"+(v.bailian?"已开启":"已关闭")+" · 云检索"+(v.retrieval?"已配置":"待配置");
    perm("resources").textContent="凭据及空间"+state(v.credentialsConfigured)+" · Memory "+state(v.memoryConfigured)+" · 知识库"+state(v.knowledgeConfigured);
    perm("sources").textContent="钉钉"+({disabled:"未启用",local:"仅本地",auto:"自动归档",legacy:"沿用旧版策略"}[v.dingtalk])+" · Dream "+({disabled:"已关闭",local:"仅本地",knowledge:"自动归纳并写入知识库"}[v.dream]);
    for(const field of perm("form").querySelectorAll("input"))field.checked=field.value===v.mode;
    perm("form").elements.defaultScope.value=v.defaultScope;
    perm("form").elements.dingtalk.value=v.dingtalkPreference;
    perm("save").disabled=false;
    perm("init").disabled=!v.v3||!v.bailian||!v.credentialsConfigured||v.mode==="local";
  }catch{
    perm("feedback").textContent="操作未能确认，请用 pctx permissions 核对本机配置。";
    perm("save").disabled=!permState;
  }finally{permBusy=false;}
}
perm("form").onsubmit=event=>{
  event.preventDefault();
  const body=Object.fromEntries(new FormData(event.currentTarget));
  if(!body.mode){perm("feedback").textContent="请先选择归档方式。";return;}
  if(body.mode===permState.mode)delete body.mode;
  if(body.dingtalk===permState.dingtalkPreference)delete body.dingtalk;
  permissions("/v1/permissions",body);
};
perm("init").onclick=()=>{
  if(confirm("使用已保存的模式和当前百炼空间，创建或复用记忆库、知识库并配置检索服务？可能产生费用。"))permissions("/v1/cloud/init",{type:"all"});
};
usageForm.onsubmit=event=>{event.preventDefault();usageRefresh();};
document.querySelectorAll("nav button").forEach(btn=>{
  btn.onclick = () => {
    document.querySelectorAll("nav button").forEach(b=>b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach(p=>p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById("tab-"+btn.dataset.tab).classList.add("active");
    if (btn.dataset.tab === "logs") refreshLogs();
    if (btn.dataset.tab === "usage") usageRefresh();
    if (btn.dataset.tab === "permissions") permissions();
    if (btn.dataset.tab === "memories") refreshMemories();
  };
});
Promise.all([refreshHealth(), refreshInbox(), refreshMemories(), refreshTraces(), refreshPlugins(), refreshLogs()]);
</script>
</body>
</html>`;
}
