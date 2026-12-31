import { nanoid } from "nanoid";
import { toast } from "sonner";
import type { CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import { storage } from "@workbench/services/storage/runtime";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import type { AiConfig } from "@workbench/stores/use-config-store";
import { buildGenerationConfig } from "./canvas-generation-helpers";
import { exportCanvasNodes } from "./canvas-export";
import { readNodeResource } from "./node-registry";
import { errorText, estimate, nodePrompt, orderedMedia, refreshProfile, studio, useStudio, type BatchItem, type LocalTask, type StudioProject } from "./studio";

export async function downloadNumbered(project:StudioProject, ids:string[]) {
    const media=orderedMedia(project.session.getSnapshot().nodes, ids).flatMap(node=>{
        const resource=readNodeResource(node,"export");
        if(!resource || !(resource.kind==="image"||resource.kind==="video") || !(resource.storageKey||resource.url))return [];
        return [{node,resource}];
    });
    if(!media.length)throw Error("请先选择有成片或原图的节点。");
    const rows=media.map(({node,resource},i)=>({resource,node:resource.kind==="video"?node:{...node,
        title:String(i+1).padStart(Math.max(2,String(media.length).length),"0")+"_"+node.title.replace(/\.(?:png|jpe?g|gif|webp|mp4|mov|webm)$/i,"")}}));
    const signal=AbortSignal.any([project.session.signal,...rows.map(({resource})=>resource.signal)]);
    if(!await exportCanvasNodes(rows,signal))return;
    return rows.some(row=>row.resource.kind==="video")?"已保存 "+rows.length+" 个文件。":"已打包 "+rows.length+" 个文件。";
}
export function planBatch(project:StudioProject, ids:string[], config:AiConfig) {
    const snapshot=project.session.getSnapshot();
    const profile=useStudio.getState().profile;
    const list=orderedMedia(snapshot.nodes,ids).map(node=>{
        const options=buildGenerationConfig(config,node,"video");
        const price=estimate(options,profile);
        const linked=snapshot.connections.some(c=>c.toNodeId===node.id);
        const reason=node.metadata?.status==="loading"?"正在生成":node.metadata?.tasks?.length?"请先核对原任务":
            !nodePrompt(node)&&!linked&&!(node.type==="image"&&readNodeResource(node,"render"))?"缺少提示词或参考素材":
            !options.model?"请选择视频模型":price.disabled?"模型已停用":null;
        return {node, price, options,reason};
    });
    const valid=list.filter(row=>!row.reason);
    const unknown=valid.filter(row=>row.price.amount==null).length;
    const seconds=valid.reduce((n,row)=>n+row.price.seconds,0);
    const money=valid.reduce((n,row)=>n+Math.round((row.price.amount??0)*1e6),0)/1e6;
    return {list,valid,unknown,seconds,money};
}
async function signature(project:StudioProject,node:CanvasNodeData,config:AiConfig) {
    const {connections,nodes}=project.session.getSnapshot();
    const sources=connections.filter(c=>c.toNodeId===node.id).map(c=>{
        const source=nodes.find(n=>n.id===c.fromNodeId);
        return [c.fromNodeId,source?.metadata?.storageKey,source?.metadata?.primaryImageId,source?.metadata?.content];
    });
    const {model,size,vquality,videoSeconds,videoGenerateAudio,videoMode,videoWatermark}=buildGenerationConfig(config,node,"video");
    const fields=[node.id,nodePrompt(node),node.metadata?.storageKey,model,size,vquality,videoSeconds,videoGenerateAudio,videoMode,videoWatermark,sources];
    const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(fields)));
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
}

// Persist intent before dispatch. Only an explicit resume may submit waiting rows after a restart.
export function bindStudio(project:Omit<StudioProject,"start"|"pause"|"cancel">,config:()=>AiConfig) {
    const {session}=project;
    const key="studioBatch-"+session.projectId;
    let disposed=false,paused=false,working=false;
    let latest:BatchItem[]=[];
    let saving=Promise.resolve();
    const visible=()=>!disposed&&!session.signal.aborted;
    function persist(next:BatchItem[]) {
        latest=next;
        if(visible())useStudio.setState({batch:next});
        saving=saving.catch(()=>{}).then(async()=>{await storage.preferences.setItem(key,next);});
        return saving;
    }
    const update=(id:string,patch:Partial<BatchItem>)=>persist(latest.map(row=>row.id===id?{...row,...patch}:row));
    async function reconcile() {
        if(!visible() || !latest.some(row=>row.status==="review"&&row.startedAt))return;
        const tasks=await studio<LocalTask[]>("tasks");
        if(!visible())return;
        let changed=false;
        const next=latest.map((row):BatchItem=>{
            if(row.status!=="review"||!row.startedAt)return row;
            const matches=tasks.filter(t=>t.action==="video" && t.createdAt>=row.startedAt! && t.target?.projectId===session.projectId &&
                (row.taskId?t.taskId===row.taskId:t.target.nodeId===row.nodeId));
            if(matches.length!==1)return row;
            const job=matches[0];
            const status=job.status==="completed"?"success":job.status==="cancelled"?"cancelled":job.status==="failed"?"error":"review";
            if(status==="review"&&row.taskId===job.taskId)return row;
            changed=true;
            return {...row,taskId:job.taskId,resultId:job.target?.nodeId,status,detail:status==="success"?"原任务结果已找回":status==="error"?job.message:row.detail};
        });
        if(changed)await persist(next);
    }
    const off=window.canvas75?.onChange(topic=>{
        if(topic==="tasks" && !working)void reconcile().catch(()=>{});
    });
    const ready=async()=>{
        const saved=await storage.preferences.getItem<BatchItem[]>(key);
        if(!visible()||!Array.isArray(saved))return;
        latest=saved.map(row=>row.status==="running"?{...row,status:"review",detail:"曾开始提交，请在下方核对原任务。"}:row);
        useStudio.setState({batch:latest});
        await reconcile();
        if(latest.some(r=>r.status==="waiting"||r.status==="review"))toast.info("有未完成的批量任务，可在制作中心核对。",{
            action:{label:"查看队列",onClick:()=>useStudio.getState().show("tasks")},
        });
    };
    const loading=ready().catch(()=>{toast.error("未能加载上次队列，请检查本机存储。");});
    async function run(row:BatchItem){
        if(!visible()||paused || latest.find(r=>r.id===row.id)?.status!=="waiting")return;
        const current=session.getSnapshot().nodes.find(n=>n.id===row.nodeId);
        if(!current || current.metadata?.status==="loading"||current.metadata?.tasks?.length||row.signature!==await signature(bound,current,config())){
            await update(row.id,{status:"review",detail:"节点或参数已变更，请确认后重新选择。"});return;
        }
        if(paused||!visible()||latest.find(r=>r.id===row.id)?.status!=="waiting")return;
        await update(row.id,{status:"running",startedAt:Date.now()});
        if(!visible()||latest.find(r=>r.id===row.id)?.status!=="running")return;
        try {
            const before=new Set(session.getSnapshot().nodes.map(n=>n.id));
            await project.generate(row.nodeId,nodePrompt(current));
            if(!visible())return;
            const snapshot=session.getSnapshot();
            const node=current.type==="video"?snapshot.nodes.find(n=>n.id===row.nodeId):snapshot.nodes.find(n=>
                !before.has(n.id) && n.type==="video" && snapshot.connections.some(edge=>edge.fromNodeId===row.nodeId && edge.toNodeId===n.id));
            if(latest.find(r=>r.id===row.id)?.status==="cancelled")return;
            if(!node || node.metadata?.tasks?.length || node.metadata?.status==="loading"){
                await update(row.id,{status:"review",detail:"请在原任务中查看结果。"});
            }else if(node.type==="video"&&node.metadata?.status==="error"){
                await update(row.id,{status:"error",detail:node.metadata.errorDetails});
            }else await update(row.id,{status:"success",resultId:node.id});
        } catch(error) {
            if(!visible()||latest.find(r=>r.id===row.id)?.status==="cancelled")return;
            const node=session.getSnapshot().nodes.find(n=>n.id===row.nodeId);
            const pending=node?.metadata?.tasks?.length;
            await update(row.id,{status:pending?"review":"error",detail:pending?"请先查询原任务，避免重复计费。":node?.metadata?.errorDetails||errorText(error)});
        }
    }
    const bound:StudioProject={...project,
        async start(ids,parallel,resume=false) {
            if(working)throw Error("当前批次仍在运行。");
            working=true;paused=false;
            try {
                await loading;session.signal.throwIfAborted();
                const planned=planBatch(bound,ids,config());
                const pending:BatchItem[]=[];
                const tasks=await studio<LocalTask[]>("tasks");
                for(const {node} of planned.valid){
                    if(tasks.some(t=>t.target?.projectId===session.projectId&&t.target.nodeId===node.id&&["running","paused"].includes(t.status)))throw Error(node.title+" 还有原任务，请先核对。");
                    pending.push({id:nanoid(),nodeId:node.id,title:node.title,status:"waiting",signature:await signature(bound,node,config())});
                }
                if(!pending.length)throw Error("没有可以提交的视频节点。");
                await useCanvasStore.getState().flush(session.projectId);
                if(!await studio<boolean>("verify"))throw Error("设备未激活或已停用，未提交。");
                if(!visible())return;
                if(resume){
                    const rest=latest.filter(r=>r.status==="waiting" && ids.includes(r.nodeId));
                    if(rest.length!==pending.length||rest.some(r=>!pending.some(n=>n.nodeId===r.nodeId&&n.signature===r.signature)))throw Error("部分节点已修改，请重新确认批次。");
                }
                await persist(resume?latest.filter(r=>r.status!=="waiting"||!ids.includes(r.nodeId)).concat(pending):pending);
                if(!visible())return;
                useStudio.setState({tab:"tasks",running:true});
                if(parallel){
                    const results=await Promise.allSettled(pending.map(run));
                    const failure=results.find(r=>r.status==="rejected");
                    if(failure)throw failure.reason;
                }else for(const item of pending){if(paused||!visible())break;await run(item);}
                if(visible()&&!paused)toast.info("批量队列已处理完毕，请在制作中心查看结果。");
            } finally {
                working=false;
                if(visible()){
                    useStudio.setState({running:false});
                    void refreshProfile().catch(()=>{});
                    void reconcile().catch(()=>{});
                }
            }
        },
        pause(){paused=true;},
        async cancel(id){
            const item=latest.find(r=>r.id===id);
            if(!item || !["waiting","running"].includes(item.status))return;
            const running=item.status==="running";
            await update(id,{status:"cancelled",detail:running?"已停止本机等待，上游可能仍会计费。":undefined});
            if(running)await project.stop(item.nodeId);
        },
    };
    useStudio.setState({project:bound,batch:[],running:false});
    return ()=>{
        off?.();disposed=true;paused=true;
        if(useStudio.getState().project===bound) useStudio.setState({project:undefined,batch:[],running:false,tab:undefined,ids:[]});
    };
}
