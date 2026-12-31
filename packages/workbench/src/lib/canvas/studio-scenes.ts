import { nanoid } from "nanoid";
import { CanvasNodeType, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import { uploadMediaFile } from "@workbench/services/file-storage";
import { createCanvasNode, imageMetadata, videoMetadata } from "./canvas-node-factory";
import { prepareImage } from "./canvas-session-media";
import { fitNodeSize, nodeSizeFromRatio, referenceWidth, videoGrid } from "./canvas-node-size";
import { indexMedia, mediaMentions } from "./media-mentions";
import { mediaExtension } from "./canvas-resource-references";
import { readNodeResource } from "./node-registry";
import { studio, type TeamAsset, type StudioProject } from "./studio";
import type { Shot } from "./studio-script";
import type { FolderPicture } from "./studio-folder";
import { registerCanvasNodeAsset } from "./register-canvas-asset";

type Match = { local?:CanvasNodeData; shared?:TeamAsset; picture?:FolderPicture; name:string };
type ScriptShot = Shot & { documentPath?:string };
export type Plan = ScriptShot & { refs: Match[]; issues:string[] };
const directory = (path:string) => path.slice(0,path.lastIndexOf("/")+1);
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
export function matchScenes(shots:ScriptShot[], nodes:CanvasNodeData[], library:TeamAsset[], useNames:boolean, pictures:FolderPicture[]=[]) {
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
    for(const picture of pictures){
        const item={picture,name:picture.name};
        for(const alias of titles(picture.file.name,[picture.path,picture.name]))index(alias,item);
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
    const byLength=useNames?[...names.keys()].sort((a,b)=>b.length-a.length):[];
    return shots.map((shot):Plan=>{
        const refs=new Set<Match>(), issues=new Set<string>();
        const select=(name:string)=>{
            const candidates=names.get(key(name))??[];
            const folder=candidates.filter(c=>c.picture);
            const nearby=shot.documentPath ? folder.filter(c=>directory(c.picture!.path)===directory(shot.documentPath!)) : [];
            const exact=candidates.filter(c=>c.local && key(c.name)===key(name));
            const chosen=nearby.length?nearby:folder.length?folder:exact.length?exact:candidates;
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
            for(const alias of byLength){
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

export async function insertScenes(project:StudioProject,plans:Plan[],model?:string,assets:TeamAsset[]=[],pictures:FolderPicture[]=[],videoSize="16:9") {
    const {session}=project;
    const all=new Map(assets.map(a=>[a.id,a]));
    for(const shot of plans)for(const match of shot.refs)if(match.shared)all.set(match.shared.id,match.shared);
    const prepared=new Map<string,CanvasNodeData>();
    const imageNodes=new Map<FolderPicture,CanvasNodeData>();
    const existingImages=new Map(session.getSnapshot().nodes.filter(n=>n.type===CanvasNodeType.Image && n.metadata?.storageKey)
        .map(n=>[n.metadata?.studioFolderImage,n]));
    const folderImages=new Set([...pictures,...plans.flatMap(p=>p.refs.flatMap(r=>r.picture?[r.picture]:[]))]);
    for(const picture of folderImages){
        session.signal.throwIfAborted();
        const previous=existingImages.get(picture.id);
        if(previous && previous.title===picture.name){imageNodes.set(picture,previous);continue;}
        const media=await prepareImage(picture.file,session.signal).catch(()=>{
            throw Error("无法读取图片「"+picture.path+"」，请先取消勾选这张图片或更换格式。");
        });
        const node=createCanvasNode(CanvasNodeType.Image,{x:0,y:0},{
            ...imageMetadata(media), studioFolderImage:picture.id, studioAliases:titles(picture.file.name,[picture.path])
        });
        const image={...node,title:picture.name,...fitNodeSize(media.width,media.height)};
        imageNodes.set(picture,image);
        prepared.set("folder:"+picture.id,image);
    }
    for(const item of all.values())prepared.set(item.id,await prepareShared(item,session.signal));
    session.signal.throwIfAborted();
    const snapshot=session.getSnapshot();
    for(const [picture,node] of imageNodes) {
        if(!prepared.has("folder:"+picture.id) && !snapshot.nodes.some(n=>n.id===node.id && n.metadata?.storageKey===node.metadata?.storageKey))
            throw Error("画布图片已变化，请重新预览。");
    }
    const center=project.center();
    const existing=snapshot.nodes.reduce((r,n)=>Math.max(r,n.position.x+n.width),-Infinity);
    // Scale the initial layout to the typical reference, including reused images.
    const sources=new Set([...prepared.values(),...imageNodes.values()]);
    for(const plan of plans)for(const ref of plan.refs)if(ref.local)sources.add(ref.local);
    const unit=referenceWidth(sources);
    const gapX=Math.round(unit*.16),gapY=Math.round(unit*.2);
    const lane=Math.round(unit*(1+Math.min(.5,plans.reduce((sum,p)=>sum+p.refs.length,0)/100)));
    const left=Math.max(center.x-unit/2,existing+(prepared.size?unit*.4:lane));
    const frames=plans.map(p=>nodeSizeFromRatio(p.size||videoSize,unit,unit*2)??{width:unit,height:unit*9/16});
    const shotUnits=frames.reduce((sum,frame)=>sum+frame.height/unit,0);
    // For many portrait shots use a taller grid, keeping the reading order left to right.
    const side=Math.sqrt(prepared.size);
    const rows=Math.max(side,Math.min(side*1.25,shotUnits));
    const columns=rows?Math.ceil(prepared.size/rows):1;
    const ops:CanvasDocumentOp[]=[],ids:string[]=[];
    let x=left,y=0,right=left,rowHeight=0,placed=0;
    for(const node of prepared.values()){
        if(placed && placed%columns===0){
            x=left;y+=rowHeight+gapY;rowHeight=0;
        }
        node.position={x,y};
        right=Math.max(right,x+node.width);
        rowHeight=Math.max(rowHeight,node.height);
        x+=node.width+gapX;placed++;
    }
    const gridHeight=y+rowHeight;
    for(const node of prepared.values()){
        node.position.y+=center.y-gridHeight/2;
        ops.push({type:"add_node",node});
        if(!plans.length)ids.push(node.id);
    }
    const videos=videoGrid(frames,unit,gridHeight);
    const start=prepared.size?right+lane:left;
    for(const [index,plan] of plans.entries()){
        const node=createCanvasNode(CanvasNodeType.Video,center,{
            studioScene:true,
            prompt:plan.prompt,composerContent:plan.prompt, ...(model?{model}:{}), ...(plan.seconds?{seconds:plan.seconds}:{}),
            ...(plan.vquality?{vquality:plan.vquality}:{}), ...(plan.size?{size:plan.size}:{}),
        });
        const box=videos.boxes[index];
        node.width=box.width;
        node.height=box.height;
        node.position={x:start+box.x,y:center.y-videos.height/2+box.y};
        node.title=plan.title;
        ids.push(node.id);ops.push({type:"add_node",node});
        for(const ref of plan.refs){
            const source=ref.picture?imageNodes.get(ref.picture):ref.local?snapshot.nodes.find(n=>n.id===ref.local!.id):prepared.get(ref.shared!.id);
            if(!source || (ref.local && source.title!==ref.local.title))throw Error("部分参考素材已变化，请重新预览。");
            ops.push({type:"connect_nodes",connection:{id:nanoid(),fromNodeId:source.id,toNodeId:node.id}});
        }
    }
    if(ops.length){
        await project.commit(ops,ids);
        for(const [id,node] of prepared)if(id.startsWith("folder:"))void registerCanvasNodeAsset(node,"文件夹导入");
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
