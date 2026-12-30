import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { readFile, readdir } from "node:fs/promises";

const digest=value=>createHash("sha256").update(value).digest("hex");
function reportId(task){
    return digest("canvas75-usage:"+task).slice(0,32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,"$1-$2-$3-$4-$5");
}
const modelOK=name=>typeof name==="string" && name.length>0 && name.length<=200 && !/[\x00-\x1f|]|sk-[a-z0-9]{12}/i.test(name);
const qty=(n,fallback=0)=>Number.isInteger(Number(n))&&Number(n)>0&&Number(n)<=86400?Number(n):fallback;
function charge(payload) {
    const usage=payload?.data?.usage??payload?.usage;
    if(!["USD","$"].includes(usage?.currency)||!["number","string"].includes(typeof usage.cost)||
        !/^\d+(?:\.\d{1,6})?$/.test(String(usage.cost)))return {};
    return {actual:Number(usage.cost),currency:usage.currency};
}

// A local, owner-scoped outbox. Never serialize requests, responses, paths,
// credentials, prompts, media, or raw provider identifiers into a report.
export function personalUsage(state,bridgeToken,legacy=false,workspace=join(state,"../workspace")){
    let db;
    try {
        const {DatabaseSync}=createRequire(import.meta.url)("node:sqlite");
        db=new DatabaseSync(join(state,"personal-usage.sqlite"));
        db.exec("CREATE TABLE IF NOT EXISTS reports(owner TEXT,id TEXT,body TEXT,pending INTEGER,PRIMARY KEY(owner,id));"+
            "CREATE TABLE IF NOT EXISTS charges(owner TEXT,remote TEXT,actual REAL,currency TEXT,PRIMARY KEY(owner,remote))");
    } catch { return; } // Statistics must never block the generation gateway.
    const dir=join(workspace,"private/task");
    let session,busy=false,closed=false,timer;
    const scanned=new Set(),changes=new Map();
    function wake(delay=150){
        if(!closed&&!timer&&session?.link)timer=setTimeout(()=>{timer=undefined;void flush();},delay);
    }
    async function flush(){
        if(busy || closed || !session?.link)return;
        const {owner,link}=session;
        busy=true;
        let retry=false;
        try{
            const rows=db.prepare("SELECT id,body FROM reports WHERE owner=? AND pending=1 ORDER BY rowid LIMIT 16").all(owner);
            if(!rows.length)return;
            const result=await link.call("/usage",{items:rows.map(row=>JSON.parse(row.body))});
            if(closed)return;
            if(!Array.isArray(result?.accepted))throw Error();
            const ack=db.prepare("UPDATE reports SET pending=? WHERE owner=? AND id=? AND body=?");
            for(const row of rows)ack.run(result.accepted.includes(row.id)?0:2,owner,row.id,row.body);
        }catch{retry=true;}
        finally{
            busy=false;
            if(!closed && session?.link){
                try { if(db.prepare("SELECT 1 FROM reports WHERE owner=? AND pending=1 LIMIT 1").get(session.owner))wake(retry?20000:100); }
                catch { /* Retry at the next connection. */ }
            }
        }
    }
    function save(ctx,row){
        if(closed||!modelOK(row.model)||!Number.isSafeInteger(row.started)||row.started<ctx.from)return;
        const body=JSON.stringify(row);
        db.prepare("INSERT INTO reports VALUES(?,?,?,1) ON CONFLICT(owner,id) DO UPDATE SET body=excluded.body,pending=1 WHERE reports.body<>excluded.body AND json_extract(reports.body,'$.actual') IS NULL")
            .run(ctx.owner,row.id,body);
        wake();
    }
    async function snapshot(ctx,file,historical){
        const {key,value}=JSON.parse(await readFile(join(dir,file),"utf8"));
        const s=value?.snapshot,r=value?.remote;
        if(closed||ctx.owner!==session?.owner||!s||key!==s.taskId||s.createdAt<ctx.from||!modelOK(s.model)||
            !["completed","failed","cancelled","interrupted"].includes(s.status)||value.localUsage)return;
        const entry=s.upstream?.find(e=>e.method==="POST"&&/\/v1\/(videos|images\/(?:edits|generations)|chat\/completions|responses)$/.test(e.url));
        if(!entry || !["video","image","text"].includes(s.action))return;
        const direct=/^https:\/\/(?:www\.)?75api\.com\/v1\//i.test(entry.url);
        if(direct){
            if(historical||s.createdAt<ctx.connected)return;
        }else{
            if(!entry.url.startsWith("http://127.0.0.1:17575/v1/")||s.action==="text")return;
            if(s.action==="video"){
                if(r?.call?.groupId!=="local-75api-models" ||
                    r.channelFingerprint!==digest(JSON.stringify([key,"local-75api","http://127.0.0.1:17575/v1","local-75api-models",bridgeToken])))return;
                if(!legacy && s.createdAt>=ctx.connected)return; // Native task outbox owns new jobs.
            }else if(!legacy||historical||!ctx.personal||s.createdAt<ctx.connected)return;
        }
        const body=entry.body??{},video=s.action==="video",outputs=video?qty(body.n,1):1;
        const resolution=video&&/^\d{3,4}p$/i.test(body.resolution)?String(body.resolution).toLowerCase():"";
        const cost=r?.upstreamId&&db.prepare("SELECT actual,currency FROM charges WHERE owner=? AND remote=?").get(ctx.owner,digest(String(r.upstreamId)));
        save(ctx,{id:reportId(key),model:s.model,started:s.createdAt,kind:s.action,status:s.status,outputs,resolution,
            seconds:video?qty(body.seconds)*outputs:0,images:s.action==="image"?qty(body.n,1):0,
            ...(cost||(!video||/^(completed|succeeded|done|success|finished|complete)$/i.test(entry.response?.status)?charge(entry.response):{}))});
    }
    async function history(ctx){
        for(const file of await readdir(dir)){
            if(closed||ctx.owner!==session?.owner)return;
            if(/^[a-z0-9_-]{1,100}\.json$/.test(file))await snapshot(ctx,file,true).catch(()=>{});
        }
        scanned.add(ctx.owner);
    }
    function track(req,names){
        const ctx=session;
        if(!ctx?.personal||closed)return;
        const match=req.url.match(/^\/v1\/videos\/([\w.:-]+)$/);
        if(match&&req.method==="GET"){
            return {status(payload){
                try{
                    const job=payload?.data??payload,cost=charge(payload);
                    if(closed||cost.actual==null||!/^(completed|succeeded|success|done|finished|complete|failed|cancelled)$/i.test(job?.status??job?.state))return;
                    db.prepare("INSERT OR REPLACE INTO charges VALUES(?,?,?,?)").run(ctx.owner,digest(match[1]),cost.actual,cost.currency);
                }catch{ /* A missing receipt leaves the task estimated. */ }
            }};
        }
        if(req.method!=="POST"||!["/v1/chat/completions","/v1/responses"].includes(req.url))return;
        // Text streams are not always persisted as Canvas tasks. Observe, never
        // redirect, the gateway's own stream. Retain only model and billing fields.
        const started=Date.now(),id=randomUUID();
        let model,buffer="",bytes=0;
        req.on("data",chunk=>{
            if((bytes+=chunk.length)<=1048576)buffer+=chunk.toString("latin1");
        });
        req.once("end",()=>{
            try { const name=JSON.parse(Buffer.from(buffer,"latin1").toString()).model;
                if(modelOK(name)&&names.includes(name))model=name;
            }catch{}finally{buffer="";}
        });
        return {response(res){
            if(res.statusCode<200||res.statusCode>=300)return;
            let tail="";
            res.on("data",c=>{tail=(tail+c.toString("utf8")).slice(-262144);});
            res.once("end",()=>{
                if(!model||closed)return;
                let receipt={},failed=false;
                for(const line of tail.split(/\r?\n/)){
                    try {
                        const data=JSON.parse(line.replace(/^data:\s*/,""));
                        if(data?.error||data?.type==="error")failed=true;
                        const fee=charge(data?.response??data);
                        if(fee.actual!=null)receipt=fee;
                    }catch{}
                }
                try{save(ctx,{id,model,started,kind:"text",status:failed?"failed":"completed",resolution:"",seconds:0,images:0,...receipt});}
                catch{}
            });
        }};
    }
    return {
        connect(access,profile,link){
            if(!access.id || !profile || (!profile.independent&&profile.usageVersion!==2)){session=undefined;return;}
            const previous=session?.owner===access.id?session:null;
            const from=profile.reportFrom??previous?.from??0;
            const ctx=session={owner:access.id,link,from,personal:!profile.managed,connected:previous?.connected??Date.now()};
            if(link&&from&&!scanned.has(ctx.owner)){
                scanned.add(ctx.owner);
                void history(ctx).catch(()=>scanned.delete(ctx.owner));
            }
            wake();
        },
        changed(task){
            const ctx=session;
            if(!ctx||closed||typeof task!=="string"||!task)return;
            const file=(/^[a-z0-9_-]{1,100}$/.test(task)?task:digest(task))+".json";
            clearTimeout(changes.get(file));
            changes.set(file,setTimeout(()=>{
                changes.delete(file);
                void snapshot(ctx,file,false).catch(()=>{});
            },250));
        },
        receipts(owner,items){
            return items.map(({remoteHash,...row})=>{
                const receipt=remoteHash&&db.prepare("SELECT actual,currency FROM charges WHERE owner=? AND remote=?").get(owner,remoteHash);
                return receipt?{...row,...receipt}:row;
            });
        },
        track,
        lock(){session=undefined;},
        close(){closed=true;clearTimeout(timer);for(const t of changes.values())clearTimeout(t);db.close();}
    };
}
