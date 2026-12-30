import { randomBytes, randomUUID, subtle } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";

const labels={open:"打开画布",edit:"保存节点",create:"新增节点",delete:"删除节点",move:"移动节点",connect:"添加连线",unlink:"删除连线",generate:"请求生成"};
const errors={
    conflict:"设备上的画布已变化，请查看最新版本后再提交。",
    busy:"设备上有未保存的编辑或正在运行的任务，请稍后再试。",
    inactive:"请先在该设备打开这张画布，再提交生成任务。",
    expired:"指令已过期，请核对画布状态。",
    invalid:"节点或操作不受支持，请检查输入。",
    denied:"设备未启用自用模式，或已暂停远程编辑。",
    failed:"设备未能完成操作，请核对最新画布和任务记录。",
    saved:"已保存",opened:"已打开",started:"已交给设备，生成状态请查看节点"
};
const unknown="未收到设备确认，请先检查最新画布及任务记录，避免重复提交。";
async function bounded(req,size){
    const parts=[];let total=0;
    for await(const chunk of req){total+=chunk.length;if(total>size)throw Error("size");parts.push(chunk);}
    return Buffer.concat(parts);
}
async function seal(secret,label,value){
    const key=await subtle.importKey("raw",Buffer.from(secret,"hex"),"AES-GCM",false,["encrypt"]);
    const iv=randomBytes(12);
    const bytes=await subtle.encrypt({name:"AES-GCM",iv,additionalData:Buffer.from(label)},key,Buffer.from(JSON.stringify(value)));
    return Buffer.concat([iv,Buffer.from(bytes)]).toString("base64");
}
export async function readPersonal(home){
    try {
        const rows=JSON.parse(await readFile(join(home,"personal-boards.json"),"utf8"));
        return new Set(rows.filter(id=>/^[a-f0-9]{64}$/.test(id)));
    }catch{return new Set();}
}
export function dropEditor(c){
    c.editing=false;c.opened="";
    c.pending?.done({error:unknown});
}
export async function markPersonal(team,member,id,on,send){
    if(!member?.active||member.removed||typeof on!=="boolean")return send(400,{message:"请先绑定有效设备。"});
    if(team.savingPersonal)return send(409,{message:"设置正在保存，请稍后重试。"});
    team.savingPersonal=true;
    try{
        const next=new Set(team.personal);
        if(on)next.add(id);else next.delete(id);
        const file=join(team.home,"personal-boards.json");
        const temp=file+"."+randomUUID()+".tmp";
        await writeFile(temp,JSON.stringify([...next]),{flag:"wx",mode:0o600});
        await rename(temp,file);
        team.personal=next;
        for(const c of team.clients)if(c.id===id && !c.res.destroyed){
            dropEditor(c);
            c.res.write('{"event":"workspace-policy"}\n');
        }
        team.audit("管理员",(on?"设为自用设备 · ":"取消自用设备 · ")+member.name);
        return send(200,{});
    }finally{team.savingPersonal=false;}
}

export async function receiveEditor({team,req,member,owner,send,decode,signalDashboard}){
    let msg;
    try {msg=await decode(member.key,owner+"/editor-device",await bounded(req,8192));}
    catch{return send(400);}
    const c=[...team.clients].find(v=>v.id===owner && v.stream===msg.stream && !v.res.destroyed);
    if(!c || !Number.isSafeInteger(msg.n) || msg.n<1 || typeof msg.channel!=="string" ||
        !/^[a-f0-9-]{36}$/.test(msg.channel))return send(403);
    const managed=team.personal?.has(owner)===true;
    if(msg.kind==="hello"){
        if(c.channel && c.channel!==msg.channel || msg.n<=(c.hello||0))return send(409);
        c.channel=msg.channel;c.hello=msg.n;
        return send(200,{box:await seal(member.key,owner+"/editor-policy",{channel:c.channel,n:msg.n,managed,now:Date.now()})});
    }
    if(c.channel!==msg.channel)return send(403);
    if(msg.kind==="presence"){
        if(msg.n<=(c.last||0) || msg.hello!==c.hello || msg.managed!==managed)return send(409);
        c.last=msg.n;
        c.editing=msg.enabled===true;
        c.opened=c.editing&&typeof msg.opened==="string"&&msg.opened.startsWith(owner+".")&&msg.opened.length===129?msg.opened:"";
        if(!c.editing)dropEditor(c);
        signalDashboard(team);
        return send(200,{});
    }
    if(msg.kind!=="ack"||!c.pending||c.pending.request!==msg.request||!Object.hasOwn(errors,msg.result))return send(409);
    c.pending.done({result:msg.result,uid:typeof msg.uid==="string"?msg.uid.slice(0,256):undefined});
    return send(200,{});
}

export function editorFor(team,owner){
    const connected=[...team.clients].filter(c=>c.id===owner&&c.editing&&!c.res.destroyed&&!c.res.writableEnded);
    return connected.length===1?connected[0]:undefined;
}
export async function editBoard({team,req,send,id,member,summary,session}){
    if(!member?.active||!summary.personal||!summary.revision)return send(403,{message:errors.denied});
    let data;
    try{data=JSON.parse((await bounded(req,6*1024*1024)).toString("utf8"));}
    catch{return send(400,{message:"操作数据过大或格式不正确。图片最大 4 MB。"});}
    const c=editorFor(team,id.split(".")[0]);
    if(!c||!team.sessions.has(session))return send(409,{message:errors.denied});
    if(data?.revision!==summary.revision)return send(409,{message:errors.conflict});
    const op=data.action?.op;
    if(typeof op!=="string"||!Object.hasOwn(labels,op))return send(400,{message:errors.invalid});
    if(op==="generate"&&c.opened!==id)return send(409,{message:errors.inactive});
    if(c.pending)return send(409,{message:errors.busy});
    const request=randomUUID(),seq=c.seq=(c.seq||0)+1;
    const packet={id,request,seq,channel:c.channel,expires:Date.now()+12000,revision:summary.revision,action:data.action};
    const box=await seal(member.key,c.id+"/editor-action",packet);
    if(c.pending||!team.sessions.has(session)||c!==editorFor(team,c.id)||c.seq!==seq)return send(409,{message:errors.busy});
    const reply=await new Promise(resolve=>{
        const done=value=>{clearTimeout(timer);c.pending=null;resolve(value);};
        const timer=setTimeout(()=>done({error:unknown}),20000);
        c.pending={request,done};
        try{c.res.write(JSON.stringify({event:"board-action",box})+"\n");}
        catch{done({error:unknown});}
    });
    const ok=["saved","opened","started"].includes(reply.result);
    const message=reply.error||errors[reply.result]||errors.failed;
    team.audit("管理员",labels[op]+" · "+member.name+" · "+id.slice(-8)+" · "+message);
    return send(ok?200:409,{message,uid:reply.uid});
}
