export const workspace = String.raw`
const byId = (id) => document.getElementById(id);
const names = {
  manual: "手动批准",
  auto: "自动",
  local: "仅本机",
  off: "关闭",
  on: "开启",
  default: "普通",
  private: "私密",
  search: "云端检索",
  legacy: "沿用旧策略",
  true: "开启",
  false: "关闭",
};
async function postLocal(path, body) {
  const response = await apiFetch("/v1/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error();
  return response.json();
}
function hostPanel() {
  const root = byId("hosts");
  root.innerHTML =
    '<h3>Agent 权限</h3><p>只可收紧全局权限。私密内容遵循隐私与同步设置。保存后从下一次事件起生效，接入需通过 CLI 完成。</p><select aria-label="选择宿主" id="host">' +
    Object.entries({codex:"Codex",claude:"Claude Code",cursor:"Cursor",qoder:"Qoder",antigravity:"Antigravity"})
      .map(([key,label]) => '<option value="'+key+'">'+label+'</option>').join("") +
    '</select> <button id="inspect-host">重新读取</button><div id="host-access"></div>';
  const target=byId("host-access"),select=byId("host");
  let serial=0;
  function summary(data){
    return names[data.mode]+" · 对话"+names[data.chat]+" · 文档"+names[data.documents];
  }
  async function inspect(){
    const host=select.value, serialNow=++serial;
    target.textContent="正在核对权限…";
    try{
      const data=await postLocal("hosts",{host,flags:{}});
      if(serialNow!==serial)return;
      target.innerHTML="<p><strong>"+esc(select.selectedOptions[0].text)+"</strong> · "+esc(data.status.split(" / ")[0])+" · "+(host==="antigravity"?"仅用户输入":host==="cursor"?"提示词与回复事件":host==="qoder"?"事件与用户转录":"事件与对话转录")+"</p>";
      if(!data.connected){target.innerHTML+="<p>未接入 · 暂无生效权限</p>";return;}
      if(host==="codex"&&data.diagnostics){
        const diag=data.diagnostics;
        const labels={started:"会话已开始",prompt:"已收到输入事件",reply:"已收到回复事件",received:"已收到事件",disabled:"已关闭",no_path:"未提供路径",unverified:"可读，尚未解析新消息",active:"已解析消息",pending:"等待读取完整记录",invalid:"记录异常",unavailable:"转录不可用",missing:"文件未就绪",unreadable:"无读取权限",session_metadata:"会话头不匹配",thread_mapping:"线程映射未验证",continuity:"文件连续性未验证",path_rejected:"路径未通过校验",invalid_file:"文件类型或链接异常",read_error:"读取失败",unpaired:"缺少轮次",turn_conflict:"轮次或消息标识冲突"};
        const label=value=>esc(labels[value]||value);
        const when=value=>esc(new Date(value).toLocaleString());
        target.innerHTML+="<details id='codex-diagnostics'"+(diag.unresolved?" open":"")+"><summary>逐会话诊断 · "+diag.sessions.length+" 个会话 · "+diag.unresolved+" 项未恢复</summary><p>按最近事件更新，非实时探测。升级前事件无逐会话详情。</p>"+diag.sessions.map(row=>"<p>"+esc(row.session)+" · "+when(row.updatedAt)+" · Hook："+label(row.hook)+" · 转录："+label(row.transcript)+(row.failure?" · "+label(row.failure)+" "+when(row.failedAt)+(row.recoveredAt?" · 已恢复 "+when(row.recoveredAt):" · 待验证"):"")+"</p>").join("")+"</details>";
      }
      target.innerHTML+="<p>"+(Object.keys(data.override).length?"自定义":"继承全局")+" · 生效上限 "+summary(data)+"</p>";
      const patch={};
      const actions=document.createElement("div");
      for(const [key,label,values] of [["chat","对话采集",["on","off"]],["documents","文档归档",["on","off"]],["mode","自动化",["local","search","manual","auto"]]]){
        const field=document.createElement("label");
        field.textContent=label+" ";
        const input=document.createElement("select");
        input.id="host-"+key;
        const initial=data.override[key];
        if(!initial)input.add(new Option("继承",""));
        for(const value of values)input.add(new Option(names[value],value));
        input.value=initial||"";
        input.onchange=()=>{
          if(input.value && input.value!==initial)patch[key]=input.value;
          else delete patch[key];
          save.disabled=!Object.keys(patch).length;
        };
        field.append(input);
        target.append(field," ");
      }
      async function submit(flags){
        const request={host,flags,revision:data.revision};
        const current=++serial;
        target.querySelectorAll("select,button").forEach(control=>control.disabled=true);
        try{
          const after=await postLocal("hosts",{...request,preview:true});
          if(current!==serial)return;
          if(confirm(select.selectedOptions[0].text+" · "+(flags.inherit?"恢复继承":Object.entries(flags).map(([key,value])=>({chat:"对话",documents:"文档",mode:"模式"})[key]+names[value]).join("、"))+"\n生效上限："+summary(data)+" → "+summary(after)+"\n下一次事件起生效。确认保存？"))
            await postLocal("hosts",request);
          if(current===serial)inspect();
        }catch{if(current===serial)target.textContent="保存未确认，策略或接入可能已变化，请重新读取。";}
      }
      const save=document.createElement("button"),inherit=document.createElement("button");
      save.textContent="预览并保存";save.disabled=true;save.onclick=()=>submit({...patch});
      inherit.textContent="恢复继承";inherit.disabled=!Object.keys(data.override).length;inherit.onclick=()=>submit({inherit:true});
      actions.append(save,inherit);target.append(actions);
    }catch{if(serialNow===serial)target.textContent="宿主权限不可用，请重新读取。";}
  }
  select.onchange=inspect;
  byId("inspect-host").onclick=inspect;
  inspect();
}
`;
