// Proposed FC v2 contract. Older handlers cannot grant a conditional write.
import assert from "node:assert/strict";
export function fcService(base, audience, binding) {
  const target = new URL(base);
  assert.equal(target.protocol,"https:");
  assert.ok(audience);
  async function call(action,payload){
    const oidc=new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
    oidc.searchParams.set("audience",audience);
    const token=await fetch(oidc,{headers:{authorization:"Bearer "+process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},redirect:"error"});
    assert.ok(token.ok,"OIDC unavailable");
    const {value}=await token.json();
    assert.ok(typeof value==="string" && value.length);
    const result=await fetch(target.href.replace(/\/$/,"")+"/release-v2/"+action,{
      method:"POST",headers:{authorization:"Bearer "+value,"content-type":"application/json"},
      body:JSON.stringify({binding,...payload}),redirect:"error"});
    assert.ok(result.ok,"Missing FC v2 capability or rejected request: "+result.status);
    const data=await result.json();assert.equal(data.protocol,"release-v2");return data;
  }
  return {
    async observe(key){const data=await call("observe",{key});assert.equal(data.key,key);assert.ok(Object.hasOwn(data,"object"));return data.object;},
    async presign(key,conditions){return (await call("presign",{key,conditions})).ticket;},
    async presignConditional(key,conditions){return (await call("presign",{key,conditions})).ticket;},
  };
}
