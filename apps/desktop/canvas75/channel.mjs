import { createServer } from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { configure } from "./config.mjs";
import { handle75 } from "./gateway.mjs";
import { officeClient } from "./office-client.mjs";
import { personalUsage } from "./personal-usage.mjs";
import { sampleRates } from "./office-prices.mjs";

// Only the authenticated office transport may make a generation request.
// A disconnected workstation can still edit its local projects.
export async function startChannel(state, origin, authorize, catalogSession, workspace, policyChanged) {
    const bridge=17575;
    const tokenFile=join(state,"bridge.id");
    let token,office,profile,current,catalogKey,generation=0;
    const offline={managed:true,configured:false,unavailable:true,rates:sampleRates,disabled:[],models:[]};
    try { token=await readFile(tokenFile,"utf8"); }
    catch(error){
        if(error.code!=="ENOENT")throw error;
        token=randomBytes(32).toString("hex");
        await writeFile(tokenFile,token,{flag:"wx",mode:0o600});
    }
    if(!/^[\da-f]{64}$/.test(token))throw Error("CHANNEL_STATE");
    const reporting=personalUsage(state,token,false,workspace);
    const server=createServer((req,res)=>{
        const active=current;
        if(!active?.office){
            res.writeHead(503,{"content-type":"application/json","cache-control":"no-store"});
            res.end(JSON.stringify({error:{message:!office?"管理后台未连接，生成已暂停。":!profile?.configured?"请管理员在「API配置」中填写团队密钥。":"管理员尚未启用模型。"}}));
            return;
        }
        const check=async()=>await authorize() && active===current;
        void handle75(req,res,{...active,bridge,authorize:check}).catch(()=>res.destroy());
    });
    server.listen(bridge,"127.0.0.1");
    await once(server,"listening");
    let watcher;
    function stopWatch(){
        watcher?.abort.abort();
        watcher=undefined;
    }
    function watch(link,revision){
        if (!policyChanged || !/^[0-9a-f-]{36}$/.test(revision||"")) {stopWatch();return;}
        if (watcher?.revision===revision && watcher.url===link.url && watcher.token===link.token) return;
        stopWatch();
        const abort=new AbortController(), {signal}=abort;
        watcher={revision,url:link.url,token:link.token,abort};
        void (async()=>{
            while(!signal.aborted) {
                try {
                    const reply=await link.call("/profile/watch/"+revision,undefined,false,signal);
                    if(signal.aborted)return;
                    if(reply.revision===revision)continue;
                    if(!/^[0-9a-f-]{36}$/.test(reply.revision||""))throw Error("INVALID_REVISION");
                    stopWatch();
                    policyChanged();
                    return;
                } catch {
                    if(signal.aborted)return;
                    await delay(2500,undefined,{signal}).catch(()=>{});
                }
            }
        })();
    }
    function lock(){
        stopWatch();
        generation++;
        current=office=profile=undefined;
        reporting?.lock();
    }
    return {
        get configured(){return !!current;},
        get managed(){return true;},
        get profile(){return profile??offline;},
        async summary(){
            const link=office;
            if(link){
                try{
                    const fresh=await link.call("/profile");
                    if(link===office && profile){
                        if(!fresh.managed)lock();
                        else {
                            // The catalog and its revision are committed together by connect().
                            if (fresh.revision!==profile.revision || fresh.configured!==profile.configured ||
                                JSON.stringify(fresh.models)!==JSON.stringify(profile.models) ||
                                JSON.stringify(fresh.modelLayout)!==JSON.stringify(profile.modelLayout)) policyChanged?.();
                            profile={...profile,usage:fresh.usage,policy:fresh.policy};
                        }
                    }
                }catch{if(link===office)lock();}
            }
            return this.profile;
        },
        lock,
        close(){lock();reporting?.close();server.close();server.closeAllConnections();},
        async connect(access){
            if(access.mode!=="online"||!access.certificate){lock();return;}
            const seq=++generation;
            const next=officeClient(access);
            const options=await next.call("/profile");
            if(seq!==generation)return;
            if(options.managed!==true){lock();return;}
            if(!Array.isArray(options.models))throw Error("INVALID_CATALOG");
            const names=options.configured ? options.models : [];
            const layout=options.configured ? options.modelLayout : undefined;
            const localToken=createHash("sha256").update(token+"|"+next.token).digest("hex");
            const hash=createHash("sha256").update(JSON.stringify([names,layout,localToken])).digest("hex");
            if(catalogKey!==hash){
                await configure(origin,"http://127.0.0.1:"+bridge+"/v1",localToken,names,state,"团队托管",catalogSession,layout);
                if(seq!==generation)return;
                catalogKey=hash;
            }
            profile=options;
            office=next;
            reporting?.connect(access,options,next);
            watch(next,options.revision);
            if(!names.length){current=undefined;return;}
            if(current?.token!==localToken||current.office.url!==next.url)
                current={secret:next.token,token:localToken,office:next};
        },
        // Finish syncing previously queued records even after the policy change.
        async sendUsage(owner,items){
            const link=office;
            if(!link||!link.token.startsWith(owner+"~"))return [];
            const rows=reporting?reporting.receipts(owner,items):items.map(({remoteHash,...row})=>row);
            const result=await link.call("/usage",{items:rows});
            return items.map(item=>item.id).filter(id=>result?.accepted?.includes(id));
        },
        async assets(action,value){
            if(!office)throw Error("请先连接管理后台。");
            if(action==="assets")return office.call("/assets");
            if(action==="asset"&&typeof value==="string"&&/^[a-f0-9-]{36}$/.test(value))return office.call("/assets/"+value,null,true);
            if(action==="upload"&&value?.bytes instanceof Uint8Array)return office.call("/assets",value);
            throw Error("素材参数无效。");
        }
    };
}
