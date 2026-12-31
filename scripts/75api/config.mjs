import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const root=path.dirname(fileURLToPath(import.meta.url));
export const videoSource=fs.readFileSync(path.join(root,'video75.js'),'utf8').trim();
export const groupId='local-75api-models';
const channelId='local-75api';
export const scriptId='canvas75-video-v1';

export function catalog(names,layout){
    if (layout!==undefined) {
        const scripts={text:"openai-chat-text",image:"openai-image",audio:"openai-audio",video:scriptId};
        if (!Array.isArray(layout) || layout.length!==names.length || new Set(names).size!==names.length)
            throw Error("INVALID_CATALOG");
        return layout.map((item,i)=>{
            const name=names[i];
            if (!item || item.model!==name || typeof name!=="string" || !name || /[\r\n]|^sk-/i.test(name) ||
                !Object.hasOwn(scripts,item.capability) || typeof item.provider!=="string" || typeof item.collection!=="string")
                throw Error("INVALID_CATALOG");
            const maxVideoSeconds = item.maxVideoSeconds ?? 30;
            if (item.capability==="video" && (!Number.isSafeInteger(maxVideoSeconds) || maxVideoSeconds<4)) throw Error("INVALID_CATALOG");
            return {name,capability:item.capability,scriptId:scripts[item.capability],managedProvider:item.provider,collection:item.collection,
                ...(item.capability==="video"?{maxVideoSeconds}:{})};
        });
    }
    const priority=['happywan','seedance-2.5-flash-720p','wan-3.0-快速-1080p','minimax_h3','magi2','seedance-2.0-720p','gpt-image-2','nano-banana-pro-2k','deepseek-v4.1-flash','gemini-3.8-flash'];
    const rank=n=>priority.includes(n)?priority.indexOf(n):99;
    return [...new Set(names)].filter(n=>typeof n==='string' && n && n.length<200 && !/[\r\n]/.test(n) && !/^sk-/i.test(n))
      .sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b)).map(name=>{
        if (/^(?:happywan|seedance|sd-2\.|muse-video|veo-|grok-imagine-video|wan[-\d]|minimax[_-]h3|magi2|gemini-omni|sora|kling)|-video-/i.test(name))
            return {name, capability:'video',scriptId};
        if (/image|nano-banana|seedream|flux-|imagen-/i.test(name))
            return {name, capability:'image',scriptId:'openai-image'};
        return {name,capability:'text',scriptId:'openai-chat-text'};
    });
}
export async function local(url,route,data,method,catalogSession) {
    const response=await fetch(url+route,{method:method || (data?'POST':'GET'),headers:{'Content-Type':'application/json',...(catalogSession?{'X-Canvas-Catalog':catalogSession}:{})},
        body:data?JSON.stringify(data):undefined,redirect:'error',signal:AbortSignal.timeout(30000)});
    if (!response.ok) throw Error('CANVAS_HTTP_'+response.status+'_'+route);
    return response.json();
}
export async function configure(url,base,token,names,stateDir,groupName='开发版',catalogSession,layout) {
    const clientId='canvas75-dev-setup';
    const channels=(await local(url,'/api/channels'))?.channels || [];
    const prev=channels.find(c=>c.id===channelId);
    const models=catalog(names,layout);
    // Empty is an authoritative managed catalog when every model was disabled.
    if (!models.length && (!catalogSession || names.length)) throw Error('NO_MODELS');
    const item=await local(url,'/api/storage/scripts/state');
    const value=item?.value || {version:1,state:{scripts:[],pluginScripts:[],removedBuiltinIds:[]}};
    // Refresh managed source on restart, leaving scripts edited in the UI alone.
    const stamp=path.join(stateDir,'video75.sha256');
    const digest=source=>createHash('sha256').update(source).digest('hex');
    const existing=value.state.scripts.find(s=>s.id===scriptId);
    const managed=existing && fs.existsSync(stamp) && fs.readFileSync(stamp,'utf8')===digest(existing.source);
    if (!existing) {
        value.state.scripts.push({id:scriptId,name:'75API 视频 · 多素材参考',description:'75API 视频生成与任务查询，支持 HappyWan 图文参考。',capability:'video',source:videoSource});
    }
    if (!existing || (managed && existing.source!==videoSource)) {
        if (existing) existing.source=videoSource;
        await local(url,'/api/storage/scripts/state',{value,clientId},'PUT');
    }
    if (!existing || existing.source===videoSource) fs.writeFileSync(stamp,digest(videoSource));
    const prevGroup=prev?.groups.find(g=>g.id===groupId);
    const group={id:groupId,name:catalogSession?groupName:prevGroup?.name || groupName,apiKey:token,models};
    // Preserve user changes when the upstream catalog stays the same.
    if (prevGroup) {
        const saved=new Map(prevGroup.models.map(m=>[m.name,m]));
        group.models=models.map(m=>{
            const old=saved.get(m.name);
            if(!old)return m;
            if(layout===undefined)return old.managedProvider?m:old;
            // Preserve local model preferences only while the calling protocol still matches.
            return old.capability===m.capability ? {...old,...m,scriptId:old.scriptId||m.scriptId} : m;
        });
    }
    const channel={id:channelId,name:catalogSession?'75API':prev?.name || '75API',baseUrl:base,
        groups:[group,...(prev?.groups || []).filter(g=>g.id!==groupId)]};
    const output=await local(url,'/api/channels',{channels:[channel,...channels.filter(c=>c.id!==channelId)],clientId},'PUT',catalogSession);
    const saved=output.channels.find(c=>c.id===channelId)?.groups[0];
    if (!saved?.hasApiKey || saved.apiKey || saved.models.length!==models.length) throw Error('CANVAS_CHANNEL');
    return saved.models;
}
