import { style, workspace } from "./workspace.ts";
export function renderLocalWebUi(version: string, authToken = ""): string {
  const safeTokenJson = JSON.stringify(authToken).replaceAll("<", "\\u003c");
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
${style}</style>
</head>
<body>
<nav aria-label="工作空间"><b id="brand"></b><small>本机工作空间<a href="#heading" id="policy" data-go="4,1">归档策略</a><span id="health-status">连接中…</span></small></nav>
<header><button id="search">搜索记忆、知识、日记和记录<kbd>⌘ K</kbd></button><select id="theme" aria-label="外观"><option value="">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></header>
<dialog id="dialog"><div class="row"><strong>本机搜索</strong><form method="dialog"><button>关闭</button></form></div><input id="term" maxlength="256" type="search" autocomplete="off" placeholder="标题、正文、标签或近期记录名称"><div id="matches"></div></dialog>
<main><h1 id="heading"></h1><div id="sub"></div><div id="extra"></div>
<section class="panel" id="tab-home">
<div class="hero"><div class="orb" id="orb" aria-hidden="true"></div><div class="eyebrow">PCTX　 /　个人上下文</div><h2>查找你的上下文</h2><div id="search-slot"></div><div class="row"><small id="index-size"></small><small>仅搜索本机</small></div></div>
<div class="columns"><div class="card"><div class="row"><h2>最近变化</h2><button class="link" data-go="2,0">全部记录 ↗</button></div><div id="recent"></div></div>
<div><div class="card" id="attention"></div>
<div class="card"><div class="row"><h2>今日用量</h2><button class="link" data-go="3,0">查看明细 ↗</button></div><div id="today"></div></div></div></div></section>
<section class="panel" id="tab-history"><div class="card">
<div class="filters"><input id="keyword" placeholder="搜索动作、描述或编号" type="search"><select id="source" aria-label="来源"><option value="">全部来源</option><option value="cli">命令行</option><option value="web">本机 Web</option><option value="engine">本地引擎</option><option value="daemon">后台服务</option><option value="dream">Dream</option><option value="dws">钉钉</option><option value="agent">智能体</option><option value="mcp">MCP</option></select><select id="state" aria-label="状态"><option value="">全部状态</option><option value="pending">待审批</option><option value="polling">等待回执</option><option value="done">完成</option><option value="partial">部分完成</option><option value="review">待审核</option><option value="success">成功</option><option value="failed">失败</option><option value="warn">警告</option><option value="error">错误</option><option value="unknown">待核验</option><option value="approved">已批准</option><option value="rejected">已拒绝</option></select>
<input id="from" type="date" aria-label="起始日期"><input id="to" type="date" aria-label="结束日期"><button id="refreshHistory">刷新</button></div>
<details class="scope"><summary>查看记录范围</summary>按本机日期查询，含结束当天。日志与检索按磁盘实际留存，归档任务仅展示授权和原始证据仍有效的批准记录，调用依照账本权限。每页 12 条，五分钟后刷新快照。文档使用修改时间，云关联不代表同步时间。未留存的事件无法恢复。</details><div id="events"></div><div class="row"><button id="prev">上一页</button><small id="count"></small><button id="next">下一页</button></div></div></section>
  <section aria-label="Inbox 审批台" id="tab-inbox" class="panel"><div id="inbox-list">加载中…</div></section>
  <section id="tab-memories" class="panel" aria-label="记忆浏览 &amp; Dream">
    <div id="dream-tools" class="card">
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
              <option value="private">私密</option>
            </select>
          </label>
          <label style="display:flex;align-items:center;gap:4px;cursor:pointer;">
            <input type="checkbox" id="mem-superseded" /> 显示已失效历史
          </label>
        </div>
        <button class="btn" id="refresh-memories">刷新本机索引</button>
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
      <div class="row"><strong>检索诊断</strong>
        <select id="recall-host" aria-label="检索来源">
          <option value="codex">Codex</option><option value="antigravity">Antigravity</option>
          <option value="claude">Claude Code</option><option value="cursor">Cursor</option>
          <option value="qoder">Qoder</option><option value="general">通用主动查询</option>
        </select><button id="recall-refresh">刷新诊断</button>
      </div>
      <p>每个来源最多保留 500 次，展示最近 20 次。本地仅统计授权索引。云端按返回节点计，核验后可拆分成多条。注入仅统计明确回执。</p>
      <div id="recall-details"></div>
    </div>
    <div class="card">
      <div class="row">
        <input id="q-input" type="text" placeholder="输入测试查询，观察 Tier 0/1/2 命中与裁剪..." />
        <select id="query-mode" aria-label="检索策略"><option value="local">本机索引</option><option value="memories">记忆 · 可能联网</option><option value="chunks">知识 · 可能联网</option><option value="hybrid">混合 · 可能联网</option></select><label><input type="checkbox" id="query-cloud" checked disabled> 云端检索（发送检索词）</label><label><input type="checkbox" id="query-dingtalk" checked disabled>钉钉文档</label><label><input type="checkbox" id="query-ai" disabled>仅本次 AI 主题补查</label><label><input type="checkbox" id="query-private">包含私人知识（仅本地，本次有效）</label><button class="btn primary" id="q-run">调试检索</button>
      </div>
      <pre id="q-result" style="display:none;margin-top:10px;"></pre>
    </div>

  </section>
  <section id="tab-plugins" class="panel">
    <div class="row" style="margin-bottom:10px;">
      <span>启用或重载来源可能开始采集</span>
      <div id="document-search"></div><button class="btn" id="plugin-mode"></button><button class="btn" id="reload-plugins">重新加载插件</button>
    </div>
    <div id="plugin-list">Loading...</div>
  </section>
  <section id="tab-usage" aria-label="用量与调用明细" class="panel">
    <div class="card">
      <h2>服务分布</h2>
      <p>仅统计 pctx 发起的操作，包含后台任务。</p>
      <div id="chart"></div><details><summary>筛选时间、模型与用途</summary><form id="usage-form">
        <label>类别 <select name="kind"><option value="all">全部</option><option value="model">模型</option><option value="memory">记忆</option><option value="knowledge">知识库</option><option value="decision">规则</option></select></label>
        <label>活动 <select name="activity"><option value="">全部</option><option value="retry">重试</option><option value="poll">轮询</option><option value="cache">缓存</option><option value="failed">失败</option></select></label>
        <label>追踪编号 <input name="trace" autocomplete="off"></label>
        <label>来源 <input name="source" placeholder="web / cli / mcp"></label>
        <label>起始 <input name="from" type="date"></label>
        <label>截止（不含） <input name="to" type="date"></label>
        <label>时区 <input name="tz" value="Asia/Shanghai"></label>
        <label>模型 <input name="model" placeholder="qwen-plus"></label>
        <label>视图 <select name="view"><option value="">默认</option><option value="command">命令</option><option value="attempt">单次发送</option></select></label>
        <label>操作 <input name="operation" placeholder="search"></label>
        <label>命令 <input name="command" placeholder="pctx.kb.sync"></label>
        <label>用途 <select name="purpose"><option value="">全部</option><option>split</option><option>route</option><option>synthesis</option><option>privacy</option></select></label>
        <button class="btn primary">查询</button>
      </form></details>
      <section id="pipeline" style="line-height:1.8;overflow-wrap:anywhere"></section>
      <p id="usage-stats" role="status"></p>
      <div style="overflow:auto"><table><thead><tr><th>时间</th><th>操作</th><th>来源</th><th>模型</th><th>状态</th><th>发送</th><th>已知 token</th><th>详情</th></tr></thead><tbody id="usage-rows"></tbody></table></div>
      <button class="btn" disabled id="usage-prev">上一页</button> <button id="usage-next" class="btn" disabled>下一页</button>
      <pre id="usage-detail" style="white-space:pre-wrap"></pre>
    </div>
  </section>
  <section id="tab-permissions" class="panel">
    <output id="perm-feedback" role="status"></output>
    <form aria-label="初始化与权限" id="perm-form" class="card">
      <div id="policyForm">
      <p id="perm-current">正在读取本机配置…</p>
      <div id="perm-options">
        <label><input type="radio" name="mode" value="local"> 仅本地<small>本地记录、检索和日记治理，关闭百炼。</small></label>
        <label><input type="radio" name="mode" value="search"> 云端检索<small>允许发送普通检索词，不自动提交日记。</small></label>
        <label><input type="radio" name="mode" value="manual"> 手动批准<small>按次授权模型处理文件，确认候选后写库。</small></label>
        <label><input type="radio" name="mode" value="auto"> 自动归档<small>新普通日记可发给模型并按结果写库。个人记忆需确认本人身份。</small></label>
      </div>
      <div id="perm-extra"></div></div>
<div id="privacy" hidden><div id="scope-option"></div><p>默认范围用于未标记的记录。仅本地和凭据保护始终有效。</p></div>
<div id="schedule" hidden></div><div id="retrieval" hidden></div>
<details id="simulate"><summary>外发影响预演</summary><label>场景 <select id="scenario"></select></label><pre id="impact"></pre></details>
<div id="preview" role="status"></div>
<div class="row" id="prefs-actions"><strong id="draft-count"></strong><button type="button" id="discard" disabled>放弃草稿</button><button id="perm-save" class="btn primary" disabled>保存设置</button></div>
    </form>
    <div class="card">
      <h2>关联百炼资源</h2>
      <p id="perm-resources"></p>
      <p>使用当前配置的凭据与业务空间，创建或复用 Memory 和知识库。已有资源可用 pctx setup 绑定。只看本页不会调用云服务。</p>
      <button id="perm-init" type="button" class="btn" disabled>初始化云资源</button>
    </div>
    <div class="card"><h2>钉钉与 Dream</h2><p id="perm-sources"></p><p>在插件页管理钉钉采集。钉钉私聊属于会话类型，外发受私聊分项授权限制。用 pctx dream status 查看归纳状态。</p></div>

  </section>
  <section id="tab-logs" class="panel" aria-label="系统日志 (Logs)">
    <details class="scope"><summary>关于 pctx</summary><p id="about-version">正在读取版本…</p></details>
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
  el.textContent = "服务在线";
  document.getElementById("about-version").textContent = h.version ? "pctx v"+h.version : "版本信息暂不可用";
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
          <button class="btn primary" data-id="\${esc(i.id)}" data-decision="approve">批准</button>
          <button class="btn danger" data-id="\${esc(i.id)}" data-decision="reject">拒绝</button>
        </div>
      </div>
      <p style="color:var(--muted);margin:6px 0;">\${esc(i.reason)}</p>
      \${i.payload?.after ? '<pre>'+esc(i.payload.after)+'</pre>' : ''}
    </div>\`).join("");
}
window.decideInbox = async (id, action) => {
  const response=await apiFetch("/v1/inbox/"+encodeURIComponent(id)+"/"+action, { method: "POST" });
  if(!response.ok)return alert("操作失败，请核对权限");
  await refreshInbox();
  if(page===2)refreshHistory();
  await refreshHealth();
};
async function refreshPlugins(){
  const data = await apiFetch("/v1/plugins").then(r=>r.json());
  const root = document.getElementById("plugin-list");
  root.innerHTML = (data.plugins||[]).map(p=>\`
    <div class="card">
      <div class="row">
        <div>
          <strong>\${esc(p.id==="dingtalk-dws"?"钉钉":p.id)}</strong>
          <span class="badge \${p.status==='running'?'ok':p.status==='degraded'?'warn':''}">\${esc(p.status)}</span>
          <span class="badge">scope: \${esc(p.scope)}</span>
          <span class="badge">\${esc(p.source)}</span>
        </div>
        <div>
          \${p.enabled
            ? '<button class="btn danger" data-plugin="'+esc(p.id)+'" data-enable="false">停用</button>'
            : '<button class="btn primary" data-plugin="'+esc(p.id)+'" data-enable="true">启用</button>'}
        </div>
      </div>
      <div style="margin-top:6px;color:var(--muted);font-size:12px;">
        支持来源　\${esc((p.schemes||[]).join(", ")||"暂无")}
        \${p.reason ? ' · '+esc(p.reason) : ''}
      </div>
    </div>\`).join("");
}
window.togglePlugin = async (id, enable) => {
  const res = await apiFetch("/v1/plugins/"+encodeURIComponent(id)+"/"+(enable?"enable":"disable"), { method: "POST" });
  if(!res.ok)return alert("操作失败，请检查授权");
  await permissions();
  await refreshPlugins();
  await refreshHealth();
};
document.getElementById("reload-plugins").onclick = async () => {
  if(!byId("discard").disabled)return alert("请先保存或放弃草稿");
  if(!confirm("重载可能触发来源采集，继续？"))return;
  if(!(await apiFetch("/v1/plugins/reload", { method: "POST" })).ok)return alert("重载失败");
  await refreshPlugins();
};
document.getElementById("query-private").onchange=document.getElementById("query-mode").onchange=()=>{byId("query-cloud").onchange=()=>{byId("query-dingtalk").disabled=!byId("query-cloud").checked||byId("query-cloud").disabled;byId("query-ai").disabled=byId("query-dingtalk").disabled||!byId("query-dingtalk").checked;};byId("query-dingtalk").onchange=byId("query-cloud").onchange;byId("query-cloud").disabled=byId("query-private").checked||byId("query-mode").value==="local";byId("query-cloud").onchange();};
document.getElementById("q-run").onclick = async () => {
  const q = document.getElementById("q-input").value.trim();
  if(!q)return;
  const mode=byId("query-mode").value;
  const includePrivate=byId("query-private").checked;
  const cloud=!includePrivate&&mode!=="local"&&byId("query-cloud").checked;
  if(cloud&&!confirm("检索可能将查询词发送到百炼及所选钉钉来源，继续？"))return;
  const box=byId("q-result");box.style.display="block";
  try{
    const result=await postLocal("query",{query:q,mode:mode==="local"?"hybrid":mode,cloud,dingtalkAI:!byId("query-ai").disabled&&byId("query-ai").checked,dingtalk:byId("query-dingtalk").checked,includePrivate});
    box.textContent=JSON.stringify(result,null,2);
    refreshHistory();
  }catch{box.textContent="检索失败，请核对参数和权限。"}finally{byId("query-ai").checked=false;byId("query-private").checked=false;byId("query-private").onchange();}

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
let memoryRequest=0;
async function refreshMemories(){
  const request=++memoryRequest;
  const kindVal = document.getElementById("mem-kind").value;
  const scopeVal = document.getElementById("mem-scope").value;
  const incSup = document.getElementById("mem-superseded").checked;
  const qs = new URLSearchParams();
  if (kindVal && kindVal !== "__hot__") qs.set("kind", kindVal);
  if (scopeVal) qs.set("scope", scopeVal);
  if (incSup) qs.set("includeSuperseded", "true");
  const data = await apiFetch("/v1/memories" + (qs.toString() ? "?" + qs.toString() : "")).then(r=>r.json());
  if(request!==memoryRequest)return;
  cachedMemoriesOverview = data;

  const st = data.statusSummary || {};
  const cloudBadge = st.cloudEnabled
    ? \`<span class="badge ok">百炼已开启 (Memory:\${st.memoryConfigured?"✓":"-"} / KB:\${st.knowledgeConfigured?"✓":"-"} · 本机同步记录:\${esc(data.kbDocsCount||0)})</span>\`
    : '<span class="badge">百炼已关闭</span>';
  const privBadge = \`<span class="badge \${st.syncPrivate||st.dreamIncludePrivate?"warn":""}">私密内容：\${st.syncPrivate?"上云同步":"仅本地"} / Dream:\${st.dreamIncludePrivate?"包含私密内容":"排除私密内容"}</span>\`;
  const cpText = data.dreamCheckpoint ? data.dreamCheckpoint.slice(0,19).replace("T"," ") : "尚未执行";
  const topics = (data.interests?.topics || []).slice(0, 6);
  document.getElementById("mem-status-bar").innerHTML =
    cloudBadge + privBadge +
    \`<span class="badge">Dream水位线: \${esc(cpText)} (\${esc(st.dreamCron||"0 23 * * *")})</span>\` +
    (topics.length ? \`<span class="badge">关注主题: \${esc(topics.join(", "))}</span>\` : "");

  const listEl = document.getElementById("mem-list");
  listEl.hidden=kindVal==="__hot__"&&part<2;
  listEl.parentElement.classList.toggle('reading',listEl.hidden);
  const hotCards = (!kindVal || kindVal === "__hot__") ? [
    { key: "__profile__", title: "profile.md (长期画像)", badge: "hot / profile", summary: (data.profile || "").slice(0, 80) },
    { key: "__active__", title: "active.md (近期活跃信号)", badge: "hot / active", summary: (data.active || "").slice(0, 80) },
  ] : [];
  const docCards = kindVal === "__hot__" ? [] : (data.documents || []).map(d => ({
    key: d.id,
    title: d.title || d.relPath,
    badge:kindName(d.kind)+" · "+(d.scope==="private"?"私密":"本机")+(d.valid_until?" · 已失效":""),
    summary: d.summary || d.relPath,
    relPath: d.relPath,
    hits: d.hits || 0,
  }));
  const allCards = kindVal==="__hot__"&&page===1&&part<2?[hotCards[part]]:[...hotCards, ...docCards];
  if (!allCards.length) {
    listEl.innerHTML = '<div class="card">暂无匹配的记忆卡片。</div>';
    document.getElementById("mem-detail").innerHTML = '<span style="color:var(--muted)">暂无内容。</span>';
    return;
  }
  if (!allCards.some(c => c.key === selectedMemKey)) {
    selectedMemKey = allCards[0].key;
  }
  listEl.innerHTML = allCards.map(c => \`
    <button class="mem-item \${c.key === selectedMemKey ? "active" : ""}" data-memory="\${esc(c.key)}">
      <div class="row">
        <strong style="font-size:13px">\${esc(c.title)}</strong>
        <span class="badge">\${esc(c.badge)}</span>
      </div>
      <div style="color:var(--muted);font-size:12px;margin-top:4px;">\${esc(c.summary || "-")}</div>

    </button>\`).join("");
  await renderSelectedMemory(selectedMemKey);
}
window.selectMemoryCard = async (key) => {
  selectedMemKey = key;
  document.querySelectorAll(".mem-item").forEach(el => el.classList.remove("active"));
  await refreshMemories();
  if(innerWidth<760)byId("mem-detail").scrollIntoView({block:"start"});
};
async function renderSelectedMemory(key){
  const box = document.getElementById("mem-detail");
  if (!cachedMemoriesOverview) return;
  if(key==="__profile__"||key==="__active__"){
    const raw=key==="__profile__"?cachedMemoriesOverview.profile:cachedMemoriesOverview.active;
    box.innerHTML=prose(raw)+original(raw);return;
  }
  const resp = await apiFetch("/v1/memories?id=" + encodeURIComponent(key)).then(r=>r.json());
  if(selectedMemKey!==key)return;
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
  box.innerHTML='<h2>'+esc(doc.title)+'</h2><small>'+esc(kindName(doc.kind))+' · '+esc(sourceName(doc.frontmatter?.source||"本机"))+' · '+esc(stamp(doc.mtimeMs))+'</small>'+prose(doc.body,doc.title)+original(doc.body,linksHtml);
}
async function triggerDreamFromUi(dryRun){
  if(!byId("discard").disabled)return alert("请先保存或放弃策略草稿");
  if(!confirm("Dream 可能访问云服务，继续？"))return;
  const out = document.getElementById("dream-output");
  out.style.display = "block";
  out.textContent = dryRun ? "正在执行 Auto Dream 预览 (不改磁盘)..." : "正在执行 Auto Dream 蒸馏...";
  const res = await apiFetch("/v1/dream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dryRun }),
  }).then(r=>r.json());
  out.textContent = JSON.stringify(res, null, 2);
  await Promise.all([refreshMemories(), refreshInbox(), refreshHealth()]);
}
document.getElementById("dream-dry-btn").onclick = () => triggerDreamFromUi(true);
document.getElementById("dream-run-btn").onclick = () => triggerDreamFromUi(false);
document.getElementById("refresh-memories").onclick = refreshMemories;
document.getElementById("mem-kind").onchange = refreshMemories;
document.getElementById("mem-scope").onchange = refreshMemories;
document.getElementById("mem-superseded").onchange = refreshMemories;
const usageForm=document.getElementById("usage-form"),usageNext=document.getElementById("usage-next");
let usageGeneration=0,usageStack=[];
usageForm.elements.kind.onchange=()=>{
 usageForm.elements.operation.value="";usageForm.elements.command.value="";usageForm.elements.view.value="";
 if(usageForm.elements.kind.value!=="model"){
  usageForm.elements.model.value="";
  usageForm.elements.purpose.value="";
 }
};
usageForm.oninput=()=>{usageGeneration++;usageNext.disabled=true;byId("usage-prev").disabled=true;byId("chart").replaceChildren();byId("usage-stats").textContent="筛选条件已修改，请查询";document.getElementById("usage-detail").textContent="";document.getElementById("usage-rows").replaceChildren();};
async function usageRefresh(cursor,back=false){
 if(!cursor&&!back)usageStack=[];
 const previous=byId('usage-prev');
 previous.disabled=true;
 const generation=++usageGeneration;
 if(!cursor)byId('chart').replaceChildren();
 const params=new URLSearchParams();
 if(cursor?.first){for(const [key,value] of new URLSearchParams(cursor.params))params.set(key,value)}else if(cursor)params.set("cursor",cursor);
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
   byId("chart").innerHTML=activity(overview);
   const flow=overview.funnel;
   const pipeline=byId("pipeline");
   pipeline.replaceChildren();
   if(flow){
     const title=document.createElement("strong");
     title.textContent="处理漏斗 · 当前身份全部保留记录（独立于用量筛选）";
     const stages=document.createElement("p");
     stages.textContent=["会话采集 "+flow.collected,"自动通知过滤 "+flow.filtered,"拆分任务 "+flow.runs,"事实 "+flow.facts,"有选项的决策 "+flow.routed,"候选 "+flow.candidates,"尝试投递的任务 "+flow.attempted,"已完成 "+flow.done,"待复核决策 "+flow.review].join(" · ");
     const why=document.createElement("details"),label=document.createElement("summary");
     label.textContent="处理原因与统计口径";
     const names={outside_scope:"文档不在授权范围",invalid_document:"文件不可用",document_requires_new_declaration:"文件变化需重新登记",document_changed_or_restricted:"文档已变化或受限",split_truncated:"输出截断",split_parse:"JSON 解析失败",split_structure:"结构不符",service_failure:"服务失败",lost_context:"覆盖或上下文不完整",mixed_subject:"主体混合",unverified_span:"引文不匹配",no_facts:"无事实",identity_unknown:"身份不足",unknown:"历史未细分",subject_unconfirmed:"主体未确认",automation:"宿主通知",model:"依据模型",rule:"本地规则",evidence_or_permission:"证据或权限异常",context_overflow:"单句过长"};
     why.append(label,"按消息、事实、任务分别计数，非转化率。旧记录未区分的原因保留未知。"+flow.reasons.map(row=>(names[row.reason]||row.reason)+" "+row.count).join(" · "));
     pipeline.append(title,stages,why);
     if(flow.speakers){
       const stats=document.createElement("p");
       stats.textContent="发言人（本人 / 他人 / 未知） "+flow.speakers.join(" / ")+" · 本人事实候选 "+flow.personal+" · 记忆任务 "+flow.memories+" · 已完成 "+flow.remembered+"。Orca 交付批次 "+flow.groups+" · 助手文档登记 "+flow.declared+" · 待处理 "+flow.waiting+" · 文档任务（含钉钉） "+flow.documents+" · 文本提取 "+flow.projected+" · 已索引 "+flow.indexed;
       pipeline.insertBefore(stats,why);
     }
   }
   if(!overview.detail){
     status.textContent="pctx · 汇总权限 · "+overview.matched+" 项 · "+overview.summary.attempts+" 次发送";
     detail.textContent="当前身份仅可查看汇总。";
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
  if(!data.items.length){const empty=rows.insertRow().insertCell();empty.colSpan=8;empty.textContent="暂无调用，请调整日期";}
  status.textContent=data.matched+" 条 · "+data.window.tz+" · "+(data.view==="attempt"?"逐次发送":"逻辑操作");
  for(const item of data.items){
   const row=rows.insertRow();
   const stamp=new Date(item.startedAt).toLocaleString("zh-CN",{timeZone:data.window.tz,hour12:false});
   const totals=item.attempts.map(attempt=>attempt.tokens?.total).filter(total=>total!=null);
   const known=totals.length?totals.reduce((sum,total)=>sum+total,0):item.kind==="model"?"未知":"—";
   const op=item.operation==="search"&&item.source==="archive"&&item.kind==="knowledge"?"入库检索探针":item.operation==="search"&&["cli","web"].includes(item.source)?"主动检索（"+item.source+"）":operationName(item.operation);
   for(const value of [stamp,item.command&&data.view==="command"?item.command:op,sourceName(item.source),item.model||item.requested||"—",humanStatus(item.status),item.attempts.length,known])row.insertCell().textContent=value;
   const button=document.createElement("button");button.textContent="展开";row.insertCell().append(button);
   button.onclick=async()=>{
    const query=new URLSearchParams({snapshot:data.snapshot,kind:item.kind,view:data.view});
    const result=await apiFetch("/v1/usage/events/"+encodeURIComponent(item.id)+"?"+query);
    const payload=await result.json();
    if(generation===usageGeneration){detail.textContent=result.ok?usageDetail(payload):"读取权限或快照已失效";detail.scrollIntoView({block:"nearest"})}
   };
  }
  previous.disabled=!usageStack.length;
  previous.onclick=()=>usageRefresh(usageStack.pop(),true);
  usageNext.disabled=!data.nextCursor;
  usageNext.onclick=()=>{usageStack.push(cursor||{first:true,params:params.toString()});usageRefresh(data.nextCursor)};
 }catch{if(generation===usageGeneration)status.textContent="查询失败，请检查权限、日期和时区";}
}
const perm=id=>document.getElementById("perm-"+id);
let permState,permBusy=false;
async function permissions(path="/v1/preferences",payload){
  if(permBusy)return;
  permBusy=true;
  perm("form").inert=true;
  perm("init").disabled=perm("save").disabled=true;
  perm("feedback").textContent=payload?"正在保存…":"";
  try {
    if(payload){
      const response=await apiFetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      if(response.status===409){perm("feedback").textContent="其他入口已修改配置。请放弃草稿并重新载入后核对。";return;}
      if(!response.ok)throw Error();
      perm("feedback").textContent="已保存。请重启 pctx 后台加载新设置。";
    }
    const result=await apiFetch("/v1/preferences");
    if(!result.ok)throw Error();
    const v=permState=await result.json();
    const state=flag=>flag?"已配置":"待配置";
    perm("current").textContent=archiveModeLabel(v)+" · 百炼"+(v.bailian?"已开启":"已关闭")+" · 云检索"+(v.retrieval?"已配置":"待配置");
    perm("resources").textContent="凭据及空间"+state(v.credentialsConfigured)+" · Memory "+state(v.memoryConfigured)+" · 知识库"+state(v.knowledgeConfigured);
    perm("sources").textContent="钉钉"+({disabled:"未启用",local:"仅本地",auto:"自动归档",legacy:"沿用原有策略"}[v.dingtalk])+" · Dream "+({disabled:"已关闭",local:"仅本地",knowledge:"自动归纳并写入知识库"}[v.dream]);
    fillSettings();
    perm("init").disabled=!v.v3||!v.bailian||!v.credentialsConfigured||v.mode==="local";
  }catch{
    perm("feedback").textContent="操作未能确认，请用 pctx permissions 核对本机配置。";
    perm("save").disabled=!permState;
  }finally{permBusy=false;perm("form").inert=false;}
}
perm("init").onclick=()=>{
  if(!byId("discard").disabled)return alert("请先保存或放弃草稿");
  if(confirm("使用已保存的模式和当前百炼空间，创建或复用记忆库、知识库并配置检索服务？将访问云服务。"))permissions("/v1/cloud/init",{type:"all"});
};
usageForm.onsubmit=event=>{event.preventDefault();usageRefresh();};
${workspace}
</script>
</body>
</html>`;
}
