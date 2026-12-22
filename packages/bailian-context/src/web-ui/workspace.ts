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
