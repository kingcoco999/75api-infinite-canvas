import { useEffect, useMemo, useState, useRef, type CSSProperties, type ReactNode } from "react";
import { ArchiveRestore, CirclePause, Clapperboard, Download, Film, FolderOpen, Images, ListChecks, LoaderCircle, Plus, RefreshCw, Upload, Video } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { toast } from "sonner";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { encodeGroupModel, modelOptionName, modelVideoMax, useEffectiveConfig } from "@workbench/stores/use-config-store";
import { clampVideoSeconds } from "@workbench/lib/media-size";
import { costText, errorText, estimate, orderedMedia, refreshProfile, studio, useStudio, type LocalTask, type StudioProject, type StudioTab, type TeamAsset } from "@workbench/lib/canvas/studio";
import { parseShots } from "@workbench/lib/canvas/studio-script";
import { scanStudioFolder, type FolderPicture, type StudioFolder } from "@workbench/lib/canvas/studio-folder";
import { assetFile, insertScenes, matchScenes, publishNode } from "@workbench/lib/canvas/studio-scenes";
import { planBatch, downloadNumbered } from "@workbench/lib/canvas/studio-batch";
import { CanvasDialog } from "./canvas-dialog";
import "./studio.css";

const tabs = [
    ["story","导入分镜",Clapperboard],["batch","批量制作",Film],["tasks","任务队列",ListChecks],
    ["library","团队素材",Images],["backup","备份与迁移",ArchiveRestore],
] as const;
const categories={role:"角色",scene:"场景",product:"商品",other:"其他"};
const states:Record<string,string>={waiting:"待提交",running:"运行中",success:"已完成",completed:"已完成",succeeded:"已完成",cancelled:"已取消",paused:"待查询",failed:"失败",interrupted:"中断",error:"失败",review:"待核对"};
const time=(v:number|string)=>new Date(v).toLocaleString("zh-CN",{hour12:false});
const close=()=>useStudio.setState({tab:undefined});
const notify=(e:unknown)=>toast.error(errorText(e));
function useAction(){
    const [busy,setBusy]=useState(false);
    const [message,setMessage]=useState("");
    const action=async(fn:()=>Promise<string|void>)=>{
        if(busy)return;
        setBusy(true);setMessage("");
        try {const text=await fn();if(text)setMessage(text);}
        catch(e){setMessage(errorText(e));}
        finally {setBusy(false);}
    };
    return {busy,action,note:busy?<div className="studio-msg" role="status"><LoaderCircle className="size-4 animate-spin"/>正在处理…</div>:message?<div className="studio-msg" role="status">{message}</div>:null};
}
function Empty({children}:{children:ReactNode}) {
    return <div className="studio-empty">{children}</div>;
}
function useLibrary(){
    const [assets,setAssets]=useState<TeamAsset[]>([]);
    const [error,setError]=useState("");
    const [loading,setLoading]=useState(true);
    const generation=useRef(0);
    const reload=async()=>{
        const n=++generation.current;
        setLoading(true);
        try {
            const items=await studio<TeamAsset[]>("assets");
            if(n===generation.current){setAssets(items);setError("");}
        }catch(e){if(n===generation.current)setError(errorText(e));}
        finally{if(n===generation.current)setLoading(false);}
    };
    useEffect(()=>{
        void reload();
        const off=window.canvas75?.onChange(topic=>{if(topic==="profile")void reload();});
        return ()=>{generation.current++;off?.();};
    },[]);
    return {assets,loading,error,reload};
}
export function StudioButton({style}:{style?:CSSProperties}) {
    const {tab,show,project,profile,running,batch}=useStudio();
    useEffect(()=>{
        void refreshProfile().catch(()=>undefined);
        return window.canvas75?.onChange(topic=>{ if(topic==="profile")void refreshProfile().catch(()=>undefined); });
    },[]);
    const select=(next:StudioTab)=>{
        if(next==="batch"||next==="story")void refreshProfile().catch(()=>undefined);
        if(tab)useStudio.setState({tab:next});
        else show(next);
    };
    const count=batch.filter(row=>row.status==="waiting"||row.status==="running").length;
    return <>
        <Button type="button" size="sm" variant="ghost" style={style} title="制作中心" aria-label="制作中心" className="inline-flex h-7 gap-1.5 px-2 text-xs" onClick={()=>select(count?"tasks":project?"story":"backup")}>
            {running?<LoaderCircle className="size-4 animate-spin"/>:<Clapperboard className="size-4"/>}
            {count?"队列 "+count:"制作中心"}
        </Button>
        <CanvasDialog title="制作中心" width={880} open={!!tab} onClose={close}>
            <div className="studio75">
                <div className="studio-nav">{tabs.map(([id,label,Icon])=><button type="button" key={id} aria-pressed={id===tab} onClick={()=>select(id)}>
                    <Icon className="size-4"/>{label}{id==="tasks"&&count?" · "+count:""}
                </button>)}</div>
                {profile?.unavailable?<div className="studio-msg">管理后台未连接，生成已暂停。仍可编辑并保存画布。<button onClick={()=>void studio("sync").catch(notify)}>重连</button></div>:null}
                {profile?.managed&&!profile.unavailable&&!profile.configured?<div className="studio-msg">团队密钥尚未配置，请联系管理员。</div>:null}
                {profile?.legacy&&!profile.unavailable?<div className="studio-msg">正在连接旧版管理后台。请管理员启动新版后台后重新连接，以使用独立运行、托管额度和团队素材。<button onClick={()=>void studio("sync").catch(notify)}>重连</button></div>:null}
                {tab==="backup"?<Backups project={project}/>:tab==="tasks"?<Tasks project={project}/>:tab==="library"?<Library project={project}/>:
                    !project?<Empty>打开一张画布后即可使用分镜导入和批量制作。</Empty>:tab==="story"?<Story key={project.session.projectId} project={project}/>:tab==="batch"?<Batch project={project}/>:null}
            </div>
        </CanvasDialog>
    </>;
}

function PictureTile({picture,selected,onToggle}:{picture:FolderPicture;selected:boolean;onToggle:()=>void}){
    const [url,setUrl]=useState("");
    const [broken,setBroken]=useState(false);
    useEffect(()=>{
        const src=URL.createObjectURL(picture.file);
        setUrl(src);setBroken(false);
        return ()=>URL.revokeObjectURL(src);
    },[picture.file]);
    return <label title={picture.path} className="folder-picture">
        <input type="checkbox" checked={selected} onChange={onToggle}/>
        {broken?<small>无法预览</small>:url?<img loading="lazy" src={url} alt="" onError={()=>setBroken(true)}/>:null}
        <span className="truncate">{picture.name}</span>
    </label>;
}

function Story({project}:{project:StudioProject}){
    const config=useEffectiveConfig();
    const {assets,loading,error}=useLibrary();
    const {busy,note,action}=useAction();
    const [source,setSource]=useState("");
    const [folder,setFolder]=useState<StudioFolder>();
    const [hidden,setHidden]=useState(new Set<string>());
    const [activeDoc,setActiveDoc]=useState("");
    const [showImages,setShowImages]=useState(false);
    const folderInput=useRef<HTMLInputElement>(null);
    const currentDoc=folder?.scripts.find(d=>d.path===activeDoc);
    const template=!!folder?.template;
    const pictures=useMemo(()=>folder?.images.filter(i=>!hidden.has(i.id))??[],[folder,hidden]);
    const loadFolder=async(files:File[])=>{
        const scanned=await scanStudioFolder(files,project.session.signal);
        if(!scanned.scripts.length&&!scanned.images.length)throw Error(scanned.warnings.join("、")||"没有找到支持的图片或 MD、TXT、Word 文档。");
        setHidden(new Set());setFolder(scanned);
        setActiveDoc(scanned.scripts[0]?.path||"");
        setShowImages(!scanned.scripts.length);
    };
    const [split,setSplit]=useState<"headings"|"paragraphs"|"lines">("headings");
    const [selection,setModel]=useState<string>();
    const [quality,setQuality]=useState("720");
    const [match,setMatch]=useState(true);
    const [library,setLibrary]=useState(true);
    const profile=useStudio(s=>s.profile);
    const nodes=project.session.getSnapshot().nodes;
    const rawPlans=useMemo(()=>{
        const scripts=folder?.scripts.filter(d=>d.selected)??[];
        if(folder?.template){
            const shots=scripts.flatMap(d=>parseShots(d.text,"sections").map(shot=>({...shot,documentPath:d.path})));
            // 只按本包的显式 @ 引用连线。正文中的 S01 等镜号不代表素材。
            return matchScenes(shots,[],[],false,pictures);
        }
        const shots=[...parseShots(source,split),...scripts.flatMap(d=>parseShots(d.text,split).map(shot=>({...shot,documentPath:d.path})))];
        return matchScenes(shots,nodes,library?assets:[],match,pictures);
    },[source,split,folder,nodes,library,assets,match,pictures]);
    const models=config.channels.flatMap(channel=>channel.groups.flatMap(g=>g.models.filter(m=>m.capability==="video").map(m=>({id:encodeGroupModel(g.id,m.name),name:m.name}))));
    const model=selection==="" || models.some(item=>item.id===selection) ? selection! : models[0]?.id??"";
    const current=model||config.videoModel;
    const maxSeconds=modelVideoMax(config,current);
    const fixed=modelOptionName(current).match(/(?:^|-)(480|720|1080)p(?:-|$)/i)?.[1];
    const plans=rawPlans.map(plan=>({
        ...plan,
        seconds:clampVideoSeconds(plan.seconds||config.videoSeconds,maxSeconds),
        vquality:fixed||quality||plan.vquality||"720",
        issues:Number(plan.seconds)>maxSeconds?[...plan.issues,`原时长 ${plan.seconds} 秒，已按模型上限设为 ${maxSeconds} 秒`]:plan.issues,
    }));
    const insert=async()=>{
        const ids=await insertScenes(project,plans,model,[],pictures,config.videoSize);
        if(!plans.length){
            if(!ids.length)return "所选图片已在画布中，无需重复导入。";
            close();toast.success("已添加 "+ids.length+" 张图片。");return;
        }
        useStudio.setState({ids,tab:"batch"});
        toast.success("已创建 "+ids.length+" 个视频节点，尚未提交生成。");
    };
    const extras=new Set(plans.flatMap(s=>s.refs.flatMap(ref=>ref.shared?[ref.shared.id]:[])));
    return <>
        <section className="studio-folder">
            <div className="studio-tools">
                <input hidden type="file" multiple ref={el=>{folderInput.current=el;el?.setAttribute("webkitdirectory","");}}
                    onChange={e=>{
                        const files=Array.from(e.currentTarget.files??[]);
                        e.currentTarget.value="";
                        if(files.length)void action(()=>loadFolder(files));
                    }}/>
                <Button variant="outline" size="sm" disabled={busy} onClick={()=>folderInput.current?.click()}>
                    <FolderOpen className="size-4"/>{folder?"更换文件夹":"上传文件夹"}
                </Button>
                {folder?<><div className="grow min-w-0"><b>{folder.name}</b>
                    <small>已选 {pictures.length} / {folder.images.length} 张图片 · {folder.scripts.filter(d=>d.selected).length} / {folder.scripts.length} 份文稿{folder.skipped?" · 已跳过 "+folder.skipped+" 个其他文件":""}</small>
                </div>
                <Button size="sm" variant="ghost" disabled={busy} onClick={()=>{setFolder(undefined);setActiveDoc("");setHidden(new Set());}}>移除文件夹</Button></>:
                    <small className="grow">制作包只读取图片和「完整视频生成提示词剧本」。普通文件夹支持图片、MD、TXT 和 Word。</small>}
            </div>
            {folder?.warnings.length?<details open={template}><summary>有 {folder.warnings.length} 项需要检查</summary>
                {folder.warnings.map(message=><small key={message}>{message}</small>)}</details>:null}
            {folder?.images.length?<><div className="studio-tools">
                <button type="button" aria-expanded={showImages} onClick={()=>setShowImages(!showImages)}><Images className="size-4"/>{showImages?"收起图片":"查看图片"} · {pictures.length}</button>
                <button type="button" disabled={busy} onClick={()=>setHidden(hidden.size?new Set():new Set(folder.images.map(i=>i.id)))}>{hidden.size?"全选图片":"取消全选图片"}</button>
            </div>
            {showImages?<fieldset className="folder-images" disabled={busy}>{folder.images.map(p=><PictureTile key={p.id} picture={p} selected={!hidden.has(p.id)} onToggle={()=>{
                const next=new Set(hidden);if(!next.delete(p.id))next.add(p.id);setHidden(next);
            }}/>)}</fieldset>:null}</>:null}
            {folder?.scripts.length?<div className="folder-docs">
                {folder.scripts.map(d=><div key={d.path} className="folder-doc" data-active={d===currentDoc}>
                    <input type="checkbox" aria-label={"导入 "+d.path} checked={d.selected} disabled={busy}
                        onChange={()=>setFolder({...folder,scripts:folder.scripts.map(item=>item===d?{...item,selected:!item.selected}:item)})}/>
                    <button type="button" className="truncate" title={d.path} aria-pressed={d===currentDoc} onClick={()=>setActiveDoc(d.path)}>{d.path}</button>
                </div>)}
                {!template?<button type="button" data-active={!currentDoc} aria-pressed={!currentDoc} onClick={()=>setActiveDoc("")}>手动输入{source.trim()?" · 已包含":""}</button>:null}
            </div>:null}
        </section>
        <div className="studio-tools">{template?<small>{plans.length
            ? "按主剧本分段 · "+plans.length+" 段"+(plans.every(p=>p.seconds)?" · 共 "+plans.reduce((total,p)=>total+Number(p.seconds),0)+" 秒":"")+" · 仅匹配包内 @图片"
            : "仅导入所选图片"}</small>:<label>分段<select value={split} onChange={e=>setSplit(e.target.value as typeof split)}>
            <option value="headings">识别镜头标题</option><option value="paragraphs">按空行分段</option><option value="lines">每行一段</option>
        </select></label>}
        <label>视频模型<select disabled={busy} value={model} onChange={e=>setModel(e.target.value)}>{models.map(m=><option value={m.id} key={m.id}>{m.name}</option>)}<option value="">跟随画布</option></select></label>
        <label>清晰度<select disabled={busy||!!fixed} value={fixed||quality} onChange={e=>setQuality(e.target.value)}>
            <option value="480">480p</option><option value="720">720p</option><option value="1080">1080p</option><option value="">按剧本</option>
        </select></label><small>{fixed?"模型固定清晰度 · ":""}每个镜头最多 {maxSeconds} 秒</small></div>
        {!template||currentDoc?<textarea autoFocus key={activeDoc} className="story-input" disabled={busy} value={currentDoc?.text??source} onChange={e=>{
            const text=e.target.value;
            if(folder&&currentDoc)setFolder({...folder,scripts:folder.scripts.map(item=>item===currentDoc?{...item,text}:item)});
            else setSource(text);
        }} aria-label={currentDoc?.path||"分镜脚本"}
            placeholder={"粘贴完整分镜，支持「第 07 段」「镜头 01」等标题。\n\n镜头 01　5 秒　9:16\n@C01_分面姑娘双手.png　挑起一束面条。\n\n镜头 02　6 秒　9:16\n@P01_产品.png　特写包装。"} />:null}
        {!template?<div className="studio-tools">
            <label><input type="checkbox" checked={match} onChange={e=>setMatch(e.target.checked)}/>匹配正文中的名称和别名</label>
            <label><input type="checkbox" checked={library} onChange={e=>setLibrary(e.target.checked)}/>从团队库补充素材</label>
        </div>:null}
        {!template&&library&&error?<p className="studio-msg">团队库暂时不可用，仍可使用画布和文件夹内的图片。{error}</p>:null}
        {plans.length?<div className="studio-list">{plans.map((plan,i)=>{
            const rate=estimate({...config,model:model||config.videoModel,videoSeconds:plan.seconds||config.videoSeconds,vquality:plan.vquality||config.vquality},profile);
            return <div className="studio-row" key={i}>
                <span className="studio-index">{String(i+1).padStart(2,"0")}</span>
                <div className="grow min-w-0"><b className="truncate block" title={plan.title}>{plan.title}</b>
                    {plan.documentPath?<small className="truncate" title={plan.documentPath}>{plan.documentPath}</small>:null}
                    <small>{plan.refs.length?plan.refs.map(m=>m.name).join("、"):"无素材引用"}</small>
                    {plan.issues.length?<small className="text-amber-600 dark:text-amber-300">{plan.issues.join("、")}，保留提示词原文</small>:null}
                </div>
                <span className="shrink-0">{rate.resolution} · {rate.seconds} 秒　{costText(rate.amount)}</span>
            </div>;
        })}</div>:template?null:<p>识别后先预览分段和引用。创建节点不会发起付费请求。</p>}
        {note}
        <footer><small>{plans.length} 个分镜{pictures.length?" · "+pictures.length+" 张本机图片":""}{template?" · "+plans.reduce((sum,p)=>sum+p.refs.length,0)+" 个引用":" · "+extras.size+" 份团队素材"}</small>
            <Button disabled={busy||(!plans.length&&!pictures.length)||!!(!template&&plans.length&&library&&loading)} onClick={()=>void action(insert)}><Plus className="size-4"/>{!plans.length&&pictures.length?"导入图片":"创建视频节点"}</Button>
        </footer>
    </>;
}

function Batch({project}:{project:StudioProject}) {
    const {ids,running,profile,batch,show}=useStudio();
    const config=useEffectiveConfig();
    const {busy,note,action}=useAction();
    const [parallel,setParallel]=useState(false);
    const [confirm,setConfirm]=useState(false);
    const [omit,setOmit]=useState<Set<string>>(new Set());
    const all=planBatch(project,ids,config).list;
    const {valid,unknown,money,seconds}=planBatch(project,ids.filter(id=>!omit.has(id)),config);
    const quota=profile?.policy;
    const priced=profile?.managed&&quota&&(quota.dayMoney!=null||quota.monthMoney!=null);
    const missing=!!(priced&&unknown)||!!(profile?.managed&&quota&&profile.usage&&(
        (quota.dayMoney!=null&&profile.usage.day.unknown)||(quota.monthMoney!=null&&profile.usage.month.unknown)));
    const exceeded = (["day","month"] as const).flatMap(period=>{
        const used=profile?.usage?.[period];
        if(!quota||!used||!profile?.managed)return [];
        const checks=[["Calls",used.calls+valid.length,"次数"],["Seconds",used.seconds+seconds,"秒数"],["Money",Math.round((used.money+money)*1e6)/1e6,"金额"]] as const;
        return checks.flatMap(([kind,total,title])=>{
            const max=quota[`${period}${kind}`];
            return max!=null && total>max?[(period==="day"?"今日":"本月")+title]:[];
        });
    });
    const billingBlocked=missing||profile?.unavailable||(profile?.managed||profile?.independent)&&!profile?.configured;
    const start=async()=>{
        setConfirm(false);
        await project.start(valid.map(m=>m.node.id),parallel);
    };
    if(!all.length)return <Empty>请框选需要处理的图片或视频，再点击上方的「批量生成」或「编号下载」。</Empty>;
    return <>
        <div className="studio-tools"><b>按画布顺序处理 · {all.length} 个节点</b>
            <Button size="sm" variant="outline" disabled={busy} onClick={()=>void action(()=>downloadNumbered(project,ids.filter(id=>!omit.has(id))))}><Download className="size-4"/>编号下载</Button>
        </div>
        <div className="studio-list">{all.map(({node,price,reason})=><label key={node.id} className="studio-row">
            <input type="checkbox" checked={!omit.has(node.id)} onChange={()=>{const next=new Set(omit);if(!next.delete(node.id))next.add(node.id);setOmit(next);setConfirm(false);}}/>
            <div className="grow min-w-0"><b className="truncate block">{node.title}</b>
                <small>{reason||[price.model,price.resolution,price.seconds+" 秒"].join(" · ")}</small>
            </div>
            <span>{reason?"跳过":costText(price.amount)}</span>
        </label>)}</div>
        <div className="studio-tools"><label>执行方式<select value={parallel?"parallel":"serial"} onChange={e=>{setParallel(e.target.value==="parallel");setConfirm(false);}}>
            <option value="serial">按顺序生成</option><option value="parallel">同时提交所选任务</option></select></label>
            <span>{valid.length} 个任务 · {seconds} 秒　预计 <b>{costText(money)}</b>{unknown?" ＋ "+unknown+" 项待定价":""}</span>
        </div>
        {profile?.managed&&profile.usage?<p>托管通道 · 今日已占用 {costText(profile.usage.day.money)}{quota?.dayMoney!=null?" / "+costText(quota.dayMoney):""}，本月已占用 {costText(profile.usage.month.money)}。</p>:null}
        {exceeded.length?<p className="studio-msg">本批次预计超过{exceeded.join("、")}额度。请减少选择，或联系管理员调整额度。</p>:null}
                {billingBlocked && !profile?.independent?<p className="studio-msg">请联系管理员核对托管通道与参考价格后再生成。</p>:null}
        {confirm?<div className="studio-msg">将提交 {valid.length} 个付费请求。视频节点会写入新结果，图片会创建新视频节点。{batch.some(t=>t.status==="waiting")?"此操作会替换上次未提交的队列。":""}最终费用以平台账单为准。</div>:null}
        {note}
        <footer><small>编号下载只包含已有文件。估算不包含未定价项。</small>
            {running?<Button onClick={()=>show("tasks")}>查看运行中的队列</Button>:<>
            {confirm?<Button variant="ghost" onClick={()=>setConfirm(false)}>取消</Button>:null}
            <Button disabled={!valid.length||busy||!!billingBlocked||exceeded.length>0} onClick={()=>confirm?void action(start):setConfirm(true)}><Video className="size-4"/>{confirm?"确认提交 "+valid.length+" 项":"生成所选视频"}</Button></>}
        </footer>
    </>;
}

function Tasks({project}:{project?:StudioProject}) {
    const {busy,note,action}=useAction();
    const {batch,running,show}=useStudio();
    const [items,setItems]=useState<LocalTask[]>([]);
    const [confirm,setConfirm]=useState("");
    const [paused,setPaused]=useState(false);
    useEffect(()=>{
        let live=true, sequence=0;
        const refresh=()=>{
            const n=++sequence;
            void studio<LocalTask[]>("tasks").then(rows=>{if(live&&sequence===n)setItems(rows);},notify);
        };
        refresh();
        const off=window.canvas75?.onChange(topic=>{if(topic==="tasks")refresh();});
        return ()=>{live=false;off?.();};
    },[]);
    const results=batch.flatMap(r=>r.status==="success"?[r.resultId||r.nodeId]:[]);
    const waiting=batch.filter(row=>row.status==="waiting");
    const done=batch.filter(row=>!["waiting","running"].includes(row.status)).length;
    const retry=(id:string)=>show("batch",[id]);
    const stop=(id:string,fn:()=>Promise<unknown>)=>confirm===id?
        <Button size="sm" variant="destructive" onClick={()=>void action(async()=>{await fn();setConfirm("");})}>确认停止</Button>:
        <Button size="sm" variant="ghost" onClick={()=>setConfirm(id)}>取消</Button>;
    return <>
        {batch.length&&project?<><div className="studio-tools">
            <b>当前批次　{done} / {batch.length}</b><progress value={done} max={batch.length}/>
            {results.length?<Button variant="outline" size="sm" disabled={busy} onClick={()=>void action(()=>downloadNumbered(project,results))}><Download className="size-4"/>下载已完成</Button>:null}
            {waiting.length&&running?<Button size="sm" variant="outline" disabled={paused} onClick={()=>{project.pause();setPaused(true);}}><CirclePause className="size-4"/>{paused?"已暂停后续提交":"暂停队列"}</Button>:null}
            {waiting.length&&!running?<Button size="sm" variant="outline" onClick={()=>show("batch",waiting.map(r=>r.nodeId))}>核对并继续 {waiting.length} 项</Button>:null}
        </div>
        <div className="studio-list">{batch.map(row=><div className="studio-row" key={row.id}>
            <div className="grow min-w-0"><b>{row.title}</b>{row.detail?<small>{row.detail}</small>:null}</div>
            <span>{states[row.status]}</span>
            {row.status==="error"||row.status==="cancelled"?<Button size="sm" variant="outline" disabled={running} onClick={()=>retry(row.nodeId)}>重新核价</Button>:null}
            {row.status==="running"||row.status==="waiting"?stop(row.id,()=>project.cancel(row.id)):null}
        </div>)}</div></>:null}
        <div className="studio-tools"><b>本机任务记录</b><small>取消只停止本机等待，平台可能继续生成并扣费。</small></div>
        {confirm?<p className="studio-msg">确认取消这项任务？已经受理的请求可能仍然计费。<button onClick={()=>setConfirm("")}>返回</button></p>:null}
        {note}
        {!items.length?<Empty>尚无本机生成任务。</Empty>:<div className="studio-list">{items.map(row=>{
            const own=project&&row.target?.projectId===project.session.projectId&&row.target?.nodeId;
            return <div key={row.taskId} className="studio-row">
                <div className="grow min-w-0"><b>{row.model}</b><small>{time(row.createdAt)} · {row.taskId.slice(-8)}</small>
                    {row.message?<small>{row.message}</small>:null}</div>
                <span>{states[row.status]||row.status}</span>
                {own?<Button size="sm" variant="ghost" onClick={()=>{project.focus(own);close();}}>定位</Button>:null}
                {row.canResume?<Button size="sm" variant="outline" disabled={busy} onClick={()=>void action(async()=>{await studio("resume",row.taskId);return "已继续查询原任务。";})}>查询原任务</Button>:null}
                {["running","paused"].includes(row.status)?stop(row.taskId,()=>studio("cancel",row.taskId)):null}
                {own && !row.canResume && row.action==="video" && ["failed","interrupted","cancelled"].includes(row.status)?<Button size="sm" variant="outline" onClick={()=>retry(own)}>重试前核价</Button>:null}
            </div>;
        })}</div>}
    </>;
}

function Preview({item}:{item:TeamAsset}) {
    const ref=useRef<HTMLDivElement>(null);
    const [url,setUrl]=useState("");
    const [failed,setFailed]=useState(false);
    useEffect(()=>{
        let active=true,src="";
        const observer=new IntersectionObserver(entries=>{
            if(!entries.some(e=>e.isIntersecting))return;
            observer.disconnect();
            void assetFile(item).then(file=>{
                if(active){src=URL.createObjectURL(file);setUrl(src);}
            },()=>{if(active)setFailed(true);});
        });
        if(ref.current)observer.observe(ref.current);
        return ()=>{active=false;observer.disconnect();if(src)URL.revokeObjectURL(src);};
    },[item.id]);
    return <div className="studio-preview" ref={ref}>{failed?"无法预览":!url?<LoaderCircle className="size-4 animate-spin"/>:
        item.type.startsWith("video/")?<video controls preload="metadata" src={url}/>:<img src={url} alt={item.name}/>}</div>;
}
function Library({project}:{project?:StudioProject}) {
    const {assets,reload,loading,error}=useLibrary();
    const {busy,note,action}=useAction();
    const {ids}=useStudio();
    const [group,setGroup]=useState("");
    const [query,setQuery]=useState("");
    const selected=project?orderedMedia(project.session.getSnapshot().nodes,ids):[];
    const [source,setSource]=useState("");
    const [name,setName]=useState("");
    const [aliases,setAliases]=useState("");
    const [type,setType]=useState<TeamAsset["group"]>("role");
    const [chosen,setChosen]=useState<string[]>([]);
    const shown=assets.filter(a=>(!group||a.group===group)&&[a.name,...a.aliases,a.author].join(" ").toLowerCase().includes(query.toLowerCase()));
    const add=async()=>{
        if(!project)return;
        const toAdd=assets.filter(a=>chosen.includes(a.id));
        if(!toAdd.length)throw Error("请选择要导入的素材。");
        await insertScenes(project,[],undefined,toAdd);close();toast.success("已添加 "+toAdd.length+" 份团队素材。");
    };
    const publish=async()=>{
        const node=selected.find(n=>n.id===source);
        if(!node||!name.trim())throw Error("请选择素材并填写名称。");
        await publishNode(node,{name,aliases,group:type});setSource("");setAliases("");setName("");await reload();
        return "已共享，团队成员可引用原文件。";
    };
    return <>
        <div className="studio-tools">
            <select aria-label="素材类别" value={group} onChange={e=>setGroup(e.target.value)}><option value="">全部素材</option>{Object.entries(categories).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
            <input type="search" placeholder="搜索名称、别名或成员" value={query} onChange={e=>setQuery(e.target.value)}/>
            <Button size="sm" variant="ghost" disabled={loading} onClick={()=>void reload()}><RefreshCw className="size-4"/>刷新</Button>
            {selected.length?<Button size="sm" variant="outline" onClick={()=>{setSource(selected[0].id);setName(selected[0].title);}}><Upload className="size-4"/>共享选中素材</Button>:null}
        </div>
        {source?<div className="studio-publish">
            <div className="studio-tools">
                <select aria-label="选中素材" value={source} onChange={e=>{setSource(e.target.value);setName(selected.find(n=>n.id===e.target.value)?.title||"");}}>{selected.map(n=><option key={n.id} value={n.id}>{n.title}</option>)}</select>
                <select aria-label="共享分类" value={type} onChange={e=>setType(e.target.value as TeamAsset["group"])}>{Object.entries(categories).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
                <input aria-label="素材名称" value={name} onChange={e=>setName(e.target.value)} placeholder="固定名称"/>
                <input aria-label="素材别名" value={aliases} onChange={e=>setAliases(e.target.value)} placeholder="别名用逗号分隔"/>
            </div>
            <div className="studio-tools"><small>共享后，已激活成员可下载原文件。</small><Button size="sm" variant="ghost" onClick={()=>setSource("")}>取消</Button><Button size="sm" disabled={busy} onClick={()=>void action(publish)}>确认共享</Button></div>
        </div>:null}
        {note}
        {error?<p className="studio-msg">{error}</p>:null}
        {!shown.length?<Empty>{loading?"正在读取素材…":"暂无匹配素材。可在管理台上传，或在画布中选中图片和视频后共享。"}</Empty>:<div className="studio-grid">{shown.map(item=><div key={item.id} className="studio-asset">
            <Preview item={item}/>
            <label><input type="checkbox" checked={chosen.includes(item.id)} onChange={e=>setChosen(e.target.checked?[...chosen,item.id]:chosen.filter(id=>id!==item.id))}/><b className="truncate" title={item.name}>{item.name}</b></label>
            <small>{categories[item.group]} · {item.author}</small>
            <small>{item.aliases.join("、")||"无别名"}</small>
        </div>)}</div>}
        <footer><small>{project?"用 @名称 或别名在分镜中引用。同一份素材只导入一次。":"打开画布后可以导入素材。"}</small><Button disabled={!project||busy||!chosen.length} onClick={()=>void action(add)}>添加到画布 · {chosen.length}</Button></footer>
    </>;
}

type History = {entries:{id:string;project:string;title:string;count:number;at:number;manual:boolean}[];failed:string[];broken:number};
type ImportSource = {projects:{id:string;title:string;count:number;updatedAt:string;imported:boolean}[];damaged:number};
function Backups({project}:{project?:StudioProject}){
    const {busy,note,action}=useAction();
    const [history,setHistory]=useState<History>();
    const [filter,setFilter]=useState(project?.session.projectId||"");
    const [source,setSource]=useState<ImportSource>();
    const [checked,setChecked]=useState<string[]>([]);
    const refresh=async()=>setHistory(await studio<History>("history"));
    useEffect(()=>{void refresh().catch(notify);},[]);
    const pick=async()=>{
        const result=await studio<ImportSource|null>("inspect");
        if(!result)return;
        setSource(result);setChecked(result.projects.filter(r=>!r.imported).map(r=>r.id));
    };
    const migrate=async()=>{
        const result=await studio<{created:string[];failed:string[];skipped:string[]}>("migrate",checked);
        for(const id of result.created)await useCanvasStore.getState().reloadProject(id);
        setSource(undefined);
        await refresh();
        return "已导入 "+result.created.length+" 张，跳过 "+result.skipped.length+" 张，失败 "+result.failed.length+" 张。"+(result.failed.length?"请检查原画布和素材是否完整。":"在画布库中查看新副本。");
    };
    const recover=async(id:string)=>{
        const copy=await studio<string>("recover",id);
        await useCanvasStore.getState().reloadProject(copy);await refresh();
        return "已在画布库创建恢复副本，原画布未更改。";
    };
    const backup=async()=>{
        await useCanvasStore.getState().flush();
        const result=await studio<{saved:number;failed:string[]}>("backup");
        await refresh();return "已备份 "+result.saved+" 张画布。"+(result.failed.length?"有 "+result.failed.length+" 张未成功，请核对素材。":"");
    };
    const shown=history?.entries.filter(e=>!filter||e.project===filter);
    const titles=new Map(history?.entries.map(e=>[e.project,e.title]));
    if(project&&!titles.has(project.session.projectId))titles.set(project.session.projectId,"当前画布");
    return <>
        <div className="studio-tools"><b>本机作品</b><div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={()=>void action(pick)}><FolderOpen className="size-4"/>迁移旧画布</Button>
            <Button size="sm" disabled={busy} onClick={()=>void action(backup)}><ArchiveRestore className="size-4"/>备份全部画布</Button>
        </div></div>
        <p>保存画布时自动备份。恢复和迁移都会创建副本，保留原文件。迁移请选择包含 workspace.json 的工作区或上一级目录，密钥与个人配置不会导入。</p>
        {note}
        {source?<><div className="studio-tools"><b>已发现 {source.projects.length} 张画布</b><small>无法读取 {source.damaged} 张</small>
            <Button variant="ghost" size="sm" onClick={()=>setSource(undefined)}>返回</Button>
            <Button disabled={busy||!checked.length} size="sm" onClick={()=>void action(migrate)}>导入选中 · {checked.length}</Button></div>
            <div className="studio-list">{source.projects.map(item=><label key={item.id} className="studio-row">
                <input type="checkbox" disabled={item.imported} checked={checked.includes(item.id)} onChange={e=>setChecked(e.target.checked?[...checked,item.id]:checked.filter(id=>id!==item.id))}/>
                <b className="grow">{item.title}</b><small>{item.imported?"已导入":item.count+" 个节点"}</small><small>{time(item.updatedAt)}</small>
            </label>)}</div></>:<>
            <div className="studio-tools"><b>版本历史</b><select aria-label="历史画布" value={filter} onChange={e=>setFilter(e.target.value)}><option value="">全部画布</option>{Array.from(titles,([id,title])=><option key={id} value={id}>{title}</option>)}</select></div>
            {history&&(history.failed.length>0||history.broken>0)?<p className="studio-msg">有 {history.failed.length} 张备份失败，{history.broken} 条历史索引损坏。请检查存储目录和素材。</p>:null}
            {!shown?.length?<Empty>这里会显示每次保存的历史版本。</Empty>:<div className="studio-list">{shown.map(row=><div key={row.id} className="studio-row">
                <div className="grow min-w-0"><b className="block truncate">{row.title}</b><small>{time(row.at)} · {row.count} 个节点 · {row.manual?"手动备份":"自动保存"}</small></div>
                <Button variant="outline" size="sm" disabled={busy} onClick={()=>void action(()=>recover(row.id))}>恢复为副本</Button>
            </div>)}</div>}
        </>}
    </>;
}
