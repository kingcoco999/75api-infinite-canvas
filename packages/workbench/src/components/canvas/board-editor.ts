import { z } from "zod";
import { applyOps, type CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import { CanvasNodeType, type CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import { createCanvasNode, imageMetadata } from "@workbench/lib/canvas/canvas-node-factory";
import { normalizeConnection } from "@workbench/lib/canvas/canvas-node-geometry";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { uploadImage } from "@workbench/services/image-storage";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import type { BoardEditor, Device, EditorReply } from "./team-service";

type Active = {
    session: CanvasSession;
    busy: (uid?:string)=>boolean;
    generate: (uid:string,mode:"image"|"video",prompt:string)=>Promise<unknown>;
};
let active:Active|undefined;
const changes=new Set<()=>void>();
export function bindBoardEditor(page:Active){
    active=page;
    for(const update of changes)update();
    return ()=>{
        if(active!==page)return;
        active=undefined;
        for(const update of changes)update();
    };
}

const uid=z.string().min(1).max(256);
const title=z.string().trim().min(1).max(256);
const text=z.string().max(64000);
const coordinate=z.number().finite().min(-10000000).max(10000000);
const actionSchema=z.discriminatedUnion("op",[
    z.object({op:z.literal("open")}).strict(),
    z.object({op:z.literal("edit"),uid,title,prompt:text.optional(),text:text.optional()}).strict(),
    z.object({op:z.literal("move"),uid,x:coordinate,y:coordinate}).strict(),
    z.object({op:z.literal("delete"),uid}).strict(),
    z.object({op:z.literal("connect"),uid,from:uid}).strict(),
    z.object({op:z.literal("unlink"),uid,from:uid}).strict(),
    z.object({op:z.literal("generate"),uid}).strict(),
    z.object({op:z.literal("create"),kind:z.enum(["text","image","video"]),title,prompt:text.optional(),text:text.optional(),x:coordinate,y:coordinate,
        image:z.string().max(5592440).regex(/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/]+=*$/i).optional()}).strict(),
]);

function inEditor(){
    return document.hasFocus()&&!!document.activeElement?.closest("textarea,input,[contenteditable=true],[role=textbox]");
}
function inProgress(projectId:string){
    const state=useCanvasStore.getState();
    return !!state.saveStatus[projectId]&&state.saveStatus[projectId]!=="saved";
}
async function start(page:Active,id:string,mode:"image"|"video",prompt:string):Promise<EditorReply>{
    // The regular command can run for minutes. Confirm only its transition to loading,
    // and leave polling, billing, result persistence and cancellation with the workbench.
    return new Promise(resolve=>{
        let finished=false;
        function done(result:"started"|"failed"){
            if(finished)return;
            finished=true;clearTimeout(timer);off();resolve({result});
        }
        const off=page.session.subscribe(()=>{
            const node=page.session.getSnapshot().nodes.find(n=>n.id===id);
            if(node?.metadata?.status==="loading")done("started");
        });
        const timer=setTimeout(()=>done("failed"),10000);
        try{void page.generate(id,mode,prompt).then(()=>done("started"),()=>done("failed"));}
        catch{done("failed");}
    });
}

export function serveBoards(link:Device,signal:AbortSignal,openBoard:(id:string)=>Promise<void>){
    const report=()=>link.setCurrent(active?.session.projectId);
    changes.add(report);
    let applying=false;
    const keys=new Map<string,string>();
    const handle:BoardEditor=async(msg,valid)=>{
        const operation=actionSchema.safeParse(msg.action);
        if(!operation.success)return {result:"invalid"};
        const a=operation.data;
        const state=useCanvasStore.getState();
        if(!state.hydrated||state.loadError||applying)return {result:"busy"};
        let id=keys.get(msg.id);
        if(!id){
            for(const p of state.projects){
                if(signal.aborted||!valid())return {result:"expired"};
                const key=await link.projectKey(p.id);
                keys.set(key,p.id);
                if(key===msg.id){id=p.id;break;}
            }
        }
        if(!id||applying)return {result:"conflict"};
        const target=id;
        const get=()=>useCanvasStore.getState().openProject(target);
        const initial=get();
        const ready=()=>!signal.aborted&&valid()&&get()?.updatedAt===msg.revision&&!inProgress(target);
        if(!initial||!ready())return {result:"conflict"};
        applying=true;
        try {
            if(a.op==="open"){
                if(active?.session.projectId===target)return {result:"opened"};
                if(inEditor()||active&&(active.busy()||active.session.hasPendingPreview()||inProgress(active.session.projectId)))return {result:"busy"};
                await openBoard(target);
                return {result:"opened"};
            }
            const ops:CanvasDocumentOp[]=[];
            let created:string|undefined;
            if(a.op==="create"){
                const kind={text:CanvasNodeType.Text,image:CanvasNodeType.Image,video:CanvasNodeType.Video}[a.kind];
                const metadata:CanvasNodeMetadata={};
                if(kind===CanvasNodeType.Text)metadata.content=a.text||"";
                else if(a.prompt!==undefined)metadata.prompt=metadata.composerContent=a.prompt;
                if(a.image){
                    if(kind!==CanvasNodeType.Image)return {result:"invalid"};
                    const blob=await (await fetch(a.image,{signal})).blob();
                    if(blob.size>4194304)return {result:"invalid"};
                    Object.assign(metadata,imageMetadata(await uploadImage(blob,{signal})));
                }
                const node=createCanvasNode(kind,{x:a.x,y:a.y},metadata);
                node.title=a.title;
                created=node.id;
                ops.push({type:"add_node",node});
            }else{
                const node=initial.nodes.find(n=>n.id===a.uid);
                if(!node)return {result:"conflict"};
                const meta=node.metadata;
                if(meta?.status==="loading"||meta?.tasks?.length)return {result:"busy"};
                if(a.op==="generate"){
                    if(node.type!=="image"&&node.type!=="video")return {result:"invalid"};
                    if(!active||active.session.projectId!==target||active.session.signal.aborted)return {result:"inactive"};
                    const prompt=(meta?.composerContent??meta?.prompt??"").trim();
                    if(!prompt)return {result:"invalid"};
                    if(active.busy(node.id)||active.session.hasPendingPreview()||inEditor())return {result:"busy"};
                    if(!ready())return {result:"conflict"};
                    return await start(active,node.id,node.type,prompt);
                }
                if(a.op==="edit"){
                    const metadata:CanvasNodeMetadata={};
                    if(a.text!==undefined&&node.type==="text"){
                        metadata.content=a.text;
                        const main=meta?.primaryTextId||meta?.texts?.[0]?.id;
                        if(main)metadata.texts=meta?.texts?.map(t=>t.id===main?{...t,content:a.text!}:t);
                    }
                    if(a.prompt!==undefined&&(node.type==="image"||node.type==="video"))metadata.prompt=metadata.composerContent=a.prompt;
                    ops.push({type:"update_node",id:node.id,patch:{title:a.title},metadata});
                }
                if(a.op==="delete")ops.push({type:"delete_node",ids:[node.id]});
                if(a.op==="move")ops.push({type:"move_nodes",items:[{id:node.id,x:a.x,y:a.y}]});
                if(a.op==="connect"||a.op==="unlink"){
                    const edge=initial.connections.find(e=>e.fromNodeId===a.from&&e.toNodeId===node.id);
                    if(a.op==="unlink"){
                        if(!edge)return {result:"conflict"};
                        ops.push({type:"delete_connections",ids:[edge.id]});
                    }else{
                        const pair=normalizeConnection(a.from,node.id,initial.nodes,"source");
                        if(edge||!pair||pair.fromNodeId!==a.from||pair.toNodeId!==node.id)return {result:"invalid"};
                        ops.push({type:"connect_nodes",connection:{id:crypto.randomUUID(),fromNodeId:a.from,toNodeId:node.id}});
                    }
                }
            }
            if(!ops.length||!ready())return {result:"conflict"};
            if(active?.session.projectId===target){
                if(active.session.signal.aborted||active.session.hasPendingPreview()||inEditor()||active.busy("uid" in a?a.uid:undefined))return {result:"busy"};
                active.session.transact(ops,{source:{kind:"ui"}});
            }else{
                const graph=applyOps({nodes:initial.nodes,connections:initial.connections},ops);
                useCanvasStore.getState().updateProject(target,graph);
            }
            await useCanvasStore.getState().flush(target);
            if(!get()||inProgress(target))return {result:"failed"};
            return {result:"saved",uid:created};
        }finally{applying=false;}
    };
    const detach=link.attachEditor(handle);
    report();
    return ()=>{changes.delete(report);detach();};
}
