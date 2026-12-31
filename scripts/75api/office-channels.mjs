import { createHash, randomUUID } from "node:crypto";
import { denied } from "./office-ledger.mjs";
import { tariff } from "./office-meter.mjs";
import { sealWindows, unsealWindows } from "./protect.mjs";

const providers = {
    "75api": { name:"75API", root:"https://www.75api.com" },
    klong: { name:"恐龙", root:"https://api.klong.lat" },
};
export const interval = 6*60*60*1000;
export function providerFor(value) {
    const url=String(value||"").trim().replace(/\/+$/,"").replace(/\/v1$/i,"").toLowerCase();
    if (/^https:\/\/(?:www\.)?75api\.com$/.test(url)) return "75api";
    if (url==="https://api.klong.lat") return "klong";
    throw denied(400,"目前支持 https://www.75api.com/v1 和 https://api.klong.lat/v1，请核对地址。");
}
function alias(c, name) {
    if (c.id==="75api") return name;
    // Older clients classify models from ID patterns.
    const marker=/^(pixverse|视频超分)/i.test(name)?"-video":/^midjourney/i.test(name)?"-image":"";
    return name+marker+"-【"+c.name+"】";
}
const safe = (name, key) => typeof name==="string" && name.trim()===name && name && name.length<200 &&
    !/[\x00-\x1f|【】]|^sk-/i.test(name) && !name.includes(key) && !Object.hasOwn(Object.prototype,name);
const initial = (id,provider,name) => ({id,provider,name,enabled:true,models:[],selected:[],groups:[],group:"",prices:{}});
export async function migrate(config) {
    if (!config.channels) {
        config.channels=[];
        if (config.secret) config.channels.push({...initial("75api","75api","75API"),secret:config.secret,
            models:config.catalog,selected:config.catalog,all:true});
        delete config.secret;
    }
    const keys=new Map();
    for (const c of config.channels) if(c.secret) {
        keys.set(c.id,await unsealWindows(c.secret));
        // Refresh older price caches through the normal sync queue on the next launch.
        if(c.provider==="klong" && !c.priceSchema) c.attempt=0;
    }
    return keys;
}
async function get(fetcher,root,route,key) {
    const response=await fetcher(root+route,{redirect:"error",signal:AbortSignal.timeout(15000),
        headers:key?{authorization:"Bearer "+key,accept:"application/json"}:{accept:"application/json"}});
    if (!response.ok) throw Error();
    return response.json();
}
async function discover(fetcher,c,key) {
    const root=providers[c.provider].root;
    const [models,prices]=await Promise.allSettled([get(fetcher,root,"/v1/models",key),get(fetcher,root,"/api/pricing")]);
    const payload=models.value;
    if (!Array.isArray(payload?.data)) throw denied(400,c.name+" 获取模型失败，请核对接口、密钥权限和网络。原目录已保留。");
    const ids=payload.data.map(item=>typeof item==="string"?item:item?.id);
    const names=[...new Set(ids.filter(n=>safe(n,key)&&alias(c,n).length<200))];
    if (!names.length) throw denied(400,"该密钥没有可用模型，原目录已保留。");
    const raw=prices.value;
    c.models=names;
    c.synced=Date.now();
    c.skipped=ids.length-names.length;
    if (!Array.isArray(raw?.data) || !raw.data.length || raw.success===false) {
        c.error="价格获取失败，保留上次同步的价格，稍后会重试。";
        return;
    }
    const rows=new Map(raw.data.map(row=>[row.model_name,row]));
    const matches=names.map(name=>rows.get(name)).filter(Boolean);
    if (!matches.length && c.priced) {
        c.error="价目表未匹配到可用模型，保留上次同步的价格。";
        return;
    }
    const ratios=raw.group_ratio||{};
    const groups=row=>(Array.isArray(row.enable_groups)?row.enable_groups:[]).filter(g=>safe(g,key)&&Object.hasOwn(ratios,g));
    c.groups=[...new Set(matches.flatMap(groups))];
    const common=c.groups.filter(g=>matches.every(row=>groups(row).includes(g)));
    let found=payload.group||payload.token_group;
    if (!found && common.length===1) found=common[0];
    if (!found && matches.some(r=>new Set(groups(r).map(g=>ratios[g])).size>1)) {
        const info=await get(fetcher,root,"/api/usage/token/",key).catch(()=>null);
        found=info?.data?.group||info?.data?.token_group;
    }
    c.detected=c.groups.includes(found)?found:"";
    if(c.group && !c.groups.includes(c.group)) c.group="";
    c.ambiguous=0;
    c.prices={};
    // One token can include several disjoint model groups. A choice for one
    // set of groups must not invalidate another model's unambiguous price.
    const sets=new Map();
    c.variants={};
    for(const row of matches) {
        const options=[...new Set(groups(row))].sort();
        const unique=new Set(options.map(g=>ratios[g]));
        let chosen=[c.group,c.detected].find(g=>options.includes(g));
        if (unique.size>1) {
            const id=JSON.stringify(options);
            const preferred=c.preferences?.[id];
            if(options.includes(preferred)) chosen=preferred;
            if(!sets.has(id))sets.set(id,{id,options,example:row.model_name,count:0,selected:chosen||""});
            sets.get(id).count++;
            c.variants[row.model_name]=options.map(group=>({
                group, rules:tariff(row,ratios[group]).map(rate=>({...rate,price:rate.price/1e6}))
            })).filter(entry=>entry.rules.length);
        }
        const factor=unique.size===1 ? ratios[options[0]] : chosen ? ratios[chosen] : undefined;
        if (factor==null) c.ambiguous++;
        const rules=tariff(row,factor);
        if (rules.length) c.prices[row.model_name]=rules;
    }
    c.groupSets=[...sets.values()];
    c.priceSchema=1;
    c.priced=Date.now();
    c.error="";
}

export async function channelChange(config,keys,fetcher,body) {
    const {action,id}=body;
    let c=config.channels.find(x=>x.id===id);
    if (action==="connect" && !id) {
        const provider=providerFor(body.url), base=providers[provider].name;
        const n=config.channels.filter(x=>x.provider===provider).length;
        c=initial(n?randomUUID():provider,provider,n?base+" "+(n+1):base);
        config.channels.push(c);
    }
    if (!c || (c.archived && action!=="connect")) throw denied(404,"找不到该通道。");
    if (action==="connect") {
        if (providerFor(body.url)!==c.provider) throw denied(400,"更换平台请新增通道，避免混用历史账单。");
        const input=typeof body.key==="string"?body.key.trim():"";
        if (!input || input.length>4096 || !/^[\x21-\x7e]+$/.test(input)) throw denied(400,"请填写有效的接口密钥。");
        if ([...keys].some(([id,k])=>c.id!==id && k===input)) throw denied(400,"该密钥已配置，请直接同步已有通道。");
        if (keys.get(c.id)!==input) {
            c.group=""; c.detected=""; c.prices={}; c.priced=0; c.groups=[]; c.ambiguous=0;
            c.groupSets=[]; c.preferences={}; c.variants={}; c.priceSchema=0;
        }
        await discover(fetcher,c,input);
        c.secret=await sealWindows(input);
        c.archived=false; c.enabled=true;
        keys.set(c.id,input);
    } else if(action==="sync"||action==="syncAuto"||action==="group") {
        if (action==="group") {
            if (Array.isArray(body.choices)) {
                const sets=c.groupSets||[];
                if (body.choices.length!==sets.length || body.choices.some((entry,i)=>
                    entry?.id!==sets[i].id || (entry.group!==""&&!sets[i].options.includes(entry.group))))
                    throw denied(409,"价目表已变化，请刷新后重新选择计费分组。");
                c.preferences=Object.fromEntries(body.choices.map(entry=>[entry.id,entry.group]));
                c.group="";
            } else {
                if (body.group!==""&&!c.groups.includes(body.group)) throw denied(400,"请重新选择分组。");
                c.group=body.group;
                c.preferences={};
            }
        }
        try {
            await discover(fetcher,c,keys.get(id));
            if (action==="group" && c.error) throw denied(400,c.error);
        } catch(e) {
            if (action!=="syncAuto") throw e;
            c.error="无法读取模型，已保留上次的目录和价格，稍后重试。";
        }
    } else if(action==="addModels") {
        const names=body.all?c.models:body.models;
        if (!Array.isArray(names)||!names.length||names.some(n=>!c.models.includes(n))) throw denied(400,"请选择当前通道的可用模型。");
        c.all=!!body.all||!!c.all;
        c.selected=[...new Set([...c.selected,...names])];
        const enabled=new Set(names.map(n=>alias(c,n)));
        if(!body.all)config.disabled=config.disabled.filter(n=>!enabled.has(n));
    } else if(action==="channel") {
        c.enabled=!!body.enabled;
    } else if(action==="removeChannel") {
        const removed=new Set(c.models.map(name=>alias(c,name)));
        config.modelLayout=config.modelLayout?.filter(row=>!removed.has(row.model));
        c.enabled=false;c.archived=true;c.selected=[];c.models=[];c.prices={};c.all=false;
        c.variants={};c.groupSets=[];c.preferences={};
        delete c.secret;keys.delete(c.id);
    } else throw denied(400,"无效的通道操作。");
    if (["sync","syncAuto","connect","group"].includes(action)) c.attempt=Date.now();
    return {id:c.id, count:c.models.length, warning:c.error||"", event:({
        connect:"验证通道并获取目录",sync:"同步模型与价格",syncAuto:"自动同步模型与价格",group:"更新计费分组",
        addModels:"添加团队模型",channel:c.enabled?"启用通道":"暂停通道",removeChannel:"移除通道密钥"
    })[action]+" · "+c.name};
}
function modelType(name,rates){
    if(/^(?:happywan|seedance|sd-2\.|muse-video|veo(?:-|$)|grok-imagine-video|wan[-\d]|minimax[_-]h3|magi2|gemini-omni|sora|kling|pixverse|视频超分)|(?:^|[-_])video(?:[-_]|$)/i.test(name))return "video";
    if(/image|nano-banana|seedream|flux(?:-|$)|imagen-|midjourney|dall-e|stable-diffusion|绘图|文生图/i.test(name))return "image";
    if(/(?:^|[-_])(?:tts|audio|transcribe|whisper|lyria)(?:[-_]|$)/i.test(name))return "audio";
    if(rates.some(r=>r.unit==="second"))return "video";
    if(rates.some(r=>r.unit==="image"))return "image";
    return "text";
}

// Route aliases are stable across providers. Display categories never change the billing route.
export function saveModelLayout(config,index,body) {
    const active=new Set(index.enabledModels);
    if (!active.size || body.version!==index.layoutVersion || !Array.isArray(body.rows) || body.rows.length!==active.size)
        throw denied(409,"已启用模型或排序已变化，请刷新后重新打开排序与分类。");
    const remaining=new Set(active);
    const layout=body.rows.map(row=>{
        if (!remaining.delete(row?.model)) throw denied(409,"模型未启用或重复，请刷新后重新打开排序与分类。");
        if (!["","text","image","video","audio"].includes(row.type) || typeof row.group!=="string" ||
            /[\x00-\x1f\x7f]/.test(row.group) || /^sk-/i.test(row.group.trim()) || row.group.trim()==="全部")
            throw denied(400,"请检查模型类型和分组名称。");
        const maxVideoSeconds = row.maxVideoSeconds ?? index.layout.get(row.model)?.maxVideoSeconds ?? 30;
        if (!Number.isSafeInteger(maxVideoSeconds) || maxVideoSeconds < 4)
            throw denied(400,"视频最大秒数必须是至少 4 秒的整数。");
        return {model:row.model,type:row.type,group:row.group.trim(),maxVideoSeconds};
    });
    // Only replace active slots. Restoring a paused channel/model keeps its group and position.
    let cursor=0;
    const saved=(config.modelLayout||[]).map(row=>active.has(row.model)?layout[cursor++]:row);
    config.modelLayout=saved.concat(layout.slice(cursor));
}

function arrangeModels(config,channels,rates,catalog) {
    const saved=new Map((config.modelLayout||[]).map((row,rank)=>[row.model,{...row,rank}]));
    const prices=new Map();
    for (const [key,rate] of Object.entries(rates)) {
        const name=key.split("|")[0];
        if (!prices.has(name)) prices.set(name,[]);
        prices.get(name).push(rate);
    }
    const items=channels.flatMap(c=>c.items.map(i=>{
        const row=saved.get(i.model);
        i.channelName=c.name;
        i.channelEnabled=c.enabled;
        i.autoType=modelType(i.name,prices.get(i.model)||[]);
        i.override=row?.type||"";
        i.type=i.override||i.autoType;
        i.collection=row?.group||"";
        i.maxVideoSeconds=row?.maxVideoSeconds??30;
        i.rank=row?.rank??saved.size;
        return i;
    }));
    const families={text:0,image:1,video:2,audio:3};
    items.sort((a,b)=>a.rank-b.rank||families[a.type]-families[b.type]||a.name.localeCompare(b.name,"zh",{numeric:true}));
    const layout=new Map();
    items.forEach((item,rank)=>{
        item.rank=rank;
        if(item.added && item.channelEnabled)layout.set(item.model,{
            model:item.model,capability:item.type,collection:item.collection,provider:item.channelName,
            ...(item.type==="video"?{maxVideoSeconds:item.maxVideoSeconds}:{})
        });
    });
    catalog.push(...layout.keys());
    return layout;
}

export function routing(config,keys) {
    const routes=new Map(),catalog=[],rates={},channels=[];
    for (const c of config.channels) {
        if (c.archived) continue;
        const items=c.models.map(name=>{
            const model=alias(c,name), added=!!c.all||c.selected.includes(name);
            routes.set(model,{id:c.id,name:c.name,provider:c.provider,raw:name});
            for(const rule of c.prices[name]||[]) rates[model+(rule.resolution?"|"+rule.resolution:"")]=rule;
            return {name,model,added,variants:c.variants?.[name]||[]};
        });
        const {id,name,enabled,synced,priced,groups,group,detected,ambiguous,error,skipped,all}=c;
        channels.push({id,name,enabled,synced,priced,groups,group,detected,ambiguous,error,skipped,all,items,groupSets:c.groupSets||[],url:providers[c.provider].root+"/v1"});
    }
    for(const [name,rate] of Object.entries(config.rates)) {
        const route=routes.get(name.split("|")[0]);
        if (rate.source==="custom" || (!route && !config.channels.length) ||
            (route?.id==="75api" && !config.channels.find(c=>c.id==="75api")?.priced && rate.source==="sample")) rates[name]=rate;
    }
    const resolve=id=>{
        const c=config.channels.find(x=>x.id===id);
        if (!c || !keys.has(id)) return;
        return {root:providers[c.provider].root,key:keys.get(id),name:c.name,provider:c.provider,id};
    };
    const layout=arrangeModels(config,channels,rates,catalog);
    const disabled=new Set(config.disabled);
    const enabledModels=catalog.filter(model=>!disabled.has(model));
    const layoutVersion=createHash("sha256").update(JSON.stringify([config.modelLayout||[],enabledModels])).digest("hex");
    return {channels,catalog,rates,routes,resolve,layout,layoutVersion,enabledModels};
}
