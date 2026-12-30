import { nanoid } from "nanoid";
import { CanvasNodeType, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import { uploadMediaFile } from "@workbench/services/file-storage";
import { applyNodeConfigPatch, createCanvasNode, imageMetadata, videoMetadata } from "./canvas-node-factory";
import { prepareImage } from "./canvas-session-media";
import { fitNodeSize } from "./canvas-node-size";
import { indexMedia, mediaMentions } from "./media-mentions";
import { mediaExtension } from "./canvas-resource-references";
import { readNodeResource } from "./node-registry";
import { studio, type TeamAsset, type StudioProject } from "./studio";
import type { Shot } from "./studio-script";

type Match = { local?:CanvasNodeData; shared?:TeamAsset; name:string };
export type Plan = Shot & { refs: Match[]; issues:string[] };
const key=(value:string)=>value.normalize("NFC").trim().toLowerCase();
const titles=(name:string,aliases:string[])=>{
    const stem=name.replace(mediaExtension,"");
    const code=stem.match(/^([A-Za-z]+\d+)(?=[_\- ])/u)?.[1];
    return [...new Set([name,stem,...aliases,...(code?[code]:[])])];
};
function aliases(node:CanvasNodeData) {
    const a=node.metadata?.studioAliases;
    return Array.isArray(a)?a.filter(v=>typeof v==="string") as string[]:[];
}
export function matchScenes(shots:Shot[], nodes:CanvasNodeData[], library:TeamAsset[], useNames:boolean) {
    const local=nodes.filter(n=>["video","image"].includes(n.type) && !!(n.metadata?.storageKey || n.metadata?.content || n.metadata?.images?.some(i=>i.storageKey||i.content)));
    const names=new Map<string,Match[]>();
    const index=(name:string,item:Match)=>{
        const k=key(name);
        if(!k)return;
        const list=names.get(k)??[];
        if(!list.includes(item))list.push(item);
        names.set(k,list);
    };
    for(const n of local){
        const item={local:n,name:n.title};
        for(const alias of titles(n.title,aliases(n)))index(alias,item);
    }
    for(const asset of library){
        const existing=local.find(n=>n.metadata?.studioAssetId===asset.id);
        const item={shared:asset,name:asset.name};
        for(const alias of titles(asset.name,asset.aliases)){
            const fallback=names.get(key(alias))?.find(m=>m.local && (m.local===existing||key(m.name)===key(asset.name)));
            if(!fallback && !existing)index(alias,item);
            else if(existing && !fallback) {
                const entry=names.get(key(existing.title))?.find(m=>m.local===existing);
                if(entry)index(alias,entry);
            }
        }
    }
    const find=indexMedia(local,"");
    const lookup=(name:string)=>names.has(key(name))?[]:find(name);
    return shots.map((shot):Plan=>{
        const refs=new Set<Match>(), issues=new Set<string>();
        const select=(name:string)=>{
            const candidates=names.get(key(name))??[];
            const exact=candidates.filter(c=>c.local && key(c.name)===key(name));
            const chosen=exact.length?exact:candidates;
            if(chosen.length===1){refs.add(chosen[0]);return chosen[0];}
            issues.add((chosen.length?"重名":"未找到")+" @"+name);
        };
        const source=shot.prompt;
        let prompt="",remaining="",cursor=0;
        for(const mention of mediaMentions(source,lookup)){
            const match=select(mention.name);
            const before=source.slice(cursor,mention.start);
            remaining+=before+" ";
            prompt+=before+(match?'@“'+match.name+'”':source.slice(mention.start,mention.end));
            cursor=mention.end;
        }
        prompt+=source.slice(cursor);
        remaining=key(remaining+source.slice(cursor));
        if(useNames){
            const matches=new Set<Match>();
            for(const alias of [...names.keys()].sort((a,b)=>b.length-a.length)){
                if(!alias||!remaining.includes(alias))continue;
                // Short Latin aliases are only considered as whole identifiers.
                if(/^[a-z0-9_]+$/.test(alias) && !new RegExp("(^|[^a-z0-9_])"+alias+"($|[^a-z0-9_])").test(remaining))continue;
                const previous=refs.size;
                const match=select(alias);
                if(match && previous!==refs.size)matches.add(match);
                remaining=remaining.replaceAll(alias," ");
            }
            if(matches.size)prompt+="\n\n参考素材　"+[...matches].map(m=>'@“'+m.name+'”').join("　");
        }
        return {...shot,prompt,refs:[...refs],issues:[...issues]};
    });
}

export async function assetFile(asset:TeamAsset) {
    const data=await studio<Uint8Array>("asset",asset.id);
    return new File([new Uint8Array(data)],asset.name,{type:asset.type});
}
async function prepareShared(asset:TeamAsset,signal:AbortSignal) {
    const file=await assetFile(asset);
    signal.throwIfAborted();
    const image=asset.type.startsWith("image/");
    const media=image?await prepareImage(file,signal):await uploadMediaFile(file,"media",signal);
    const metadata=image?imageMetadata(media as Parameters<typeof imageMetadata>[0]):videoMetadata(media as Parameters<typeof videoMetadata>[0]);
    const node=createCanvasNode(image?CanvasNodeType.Image:CanvasNodeType.Video,{x:0,y:0},
        {...metadata,studioAssetId:asset.id,studioAliases:titles(asset.name,asset.aliases)});
    return {...node,title:asset.name,...fitNodeSize(media.width||1280,media.height||720)};
}

export async function insertScenes(project:StudioProject,plans:Plan[],model?:string,assets:TeamAsset[]=[]) {
    const {session}=project;
    const all=new Map(assets.map(a=>[a.id,a]));
    for(const shot of plans)for(const match of shot.refs)if(match.shared)all.set(match.shared.id,match.shared);
    const prepared=new Map<string,CanvasNodeData>();
    for(const item of all.values())prepared.set(item.id,await prepareShared(item,session.signal));
    session.signal.throwIfAborted();
    const snapshot=session.getSnapshot();
    const center=project.center();
    const existing=snapshot.nodes.reduce((r,n)=>Math.max(r,n.position.x+n.width),-Infinity);
    const left=Math.max(center.x-320,existing+150);
    let y=center.y-225;
    const ops:CanvasDocumentOp[]=[],ids:string[]=[];
    let widest=0;
    for(const node of prepared.values()){
        node.position={x:left,y};
        y+=node.height+70;
        widest=Math.max(widest,node.width);
        ops.push({type:"add_node",node});
        if(!plans.length)ids.push(node.id);
    }
    const start=left+(widest?widest+170:0);
    y=center.y-225;
    for(const plan of plans){
        const node=applyNodeConfigPatch(createCanvasNode(CanvasNodeType.Video,center),{
            prompt:plan.prompt,composerContent:plan.prompt, ...(model?{model}:{}), ...(plan.seconds?{seconds:plan.seconds}:{}),
            ...(plan.vquality?{vquality:plan.vquality}:{}), ...(plan.size?{size:plan.size}:{}),
        });
        node.position={x:start,y};node.title=plan.title;
        y+=node.height+80;
        ids.push(node.id);ops.push({type:"add_node",node});
        for(const ref of plan.refs){
            const source=ref.local?snapshot.nodes.find(n=>n.id===ref.local!.id):prepared.get(ref.shared!.id);
            if(!source || (ref.local && source.title!==ref.local.title))throw Error("部分参考素材已变化，请重新预览。");
            ops.push({type:"connect_nodes",connection:{id:nanoid(),fromNodeId:source.id,toNodeId:node.id}});
        }
    }
    if(ops.length){
        await project.commit(ops,ids);
        if(ids.length)project.focus(ids[0]);
    }
    return ids;
}
export async function publishNode(node:CanvasNodeData,info:{name:string;group:TeamAsset["group"];aliases:string}) {
    const ref=readNodeResource(node,"export");
    if(!ref || (ref.kind!=="image"&&ref.kind!=="video"))throw Error("此节点没有可共享的图片或视频。");
    const blob=ref.kind==="image"?await (await import("@workbench/services/image-storage")).readImageBlob(ref.storageKey,ref.url)
        :await (await import("@workbench/services/file-storage")).readMediaBlob(ref.storageKey,ref.url);
    await studio("upload",{...info,type:blob.type,bytes:new Uint8Array(await blob.arrayBuffer())});
}
