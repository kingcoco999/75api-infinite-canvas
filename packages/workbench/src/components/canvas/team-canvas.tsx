import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Cloud, CloudOff, LoaderCircle, RefreshCw } from "lucide-react";
import { create } from "zustand";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { useCanvasStore, type CanvasProject } from "@workbench/stores/canvas/use-canvas-store";
import { CanvasDialog } from "./canvas-dialog";
import { serveBoards } from "./board-editor";
import { captureTeamSnapshot } from "./team-snapshot";
import { connectDevice, type Device, type DeviceProfile } from "./team-service";
import { beginSharing, clearPending, confirmPending, flushPending, isSharing, markPending } from "./team-outbox";

const preference = "canvas75.sharing.paused";
const useOffice = create<{ managed?:boolean; personal?: boolean; link?: Device; profile?: DeviceProfile; status: "connecting" | "online" | "offline"; paused: boolean; revision: number }>(() => ({
    status: "connecting", paused: typeof window !== "undefined" && localStorage.getItem(preference) === "1", revision: 0,
}));

export function useDeviceProfile() {
    return useOffice(state => state.profile);
}

function pauseSharing(paused: boolean) {
    if (paused) clearPending();
    localStorage.setItem(preference, paused ? "1" : "0");
    useOffice.setState({ paused });
}
function reconnect() {
    useOffice.setState(state => ({ revision: state.revision + 1 }));
}

// Synchronize only the projects in the activated device's current workspace.
// A receipt means that a local save succeeded, not an unsaved editor mutation.
function followWorkspace(link: Device,openBoard:(id:string)=>Promise<void>) {
    const controller=new AbortController();
    const {signal}=controller;
    const dirty=new Map<string, number>();
    const synced=new Map<string, string>();
    const detach=serveBoards(link,signal,openBoard);
    const prefix="canvas75.workspace.v2."+link.owner+".";
    let serial=0, running=false, again=false, timer:ReturnType<typeof setTimeout>|undefined;
    function saved(id:string) {
        const current=synced.get(id);
        if(current)return current;
        try {return localStorage.getItem(prefix+id);} catch {return null;}
    }
    function schedule(){
        if(signal.aborted || timer!=null)return;
        timer=setTimeout(()=>{timer=undefined;void flush();},220);
    }
    async function flush(){
        if(signal.aborted)return;
        if(running){again=true;return;}
        const state=useCanvasStore.getState();
        if(!state.hydrated||state.loadError)return;
        running=true;
        try {
            const ids=new Set([...dirty.keys(),...state.projects.map(p=>p.id)]);
            for (const id of ids) {
                if(signal.aborted)return;
                const store=useCanvasStore.getState();
                const project=store.openProject(id);
                if(!project){dirty.delete(id);continue;}
                if(store.saveStatus[id] && store.saveStatus[id]!=="saved")continue;
                const rev=dirty.get(id);
                if(!rev && saved(id)===project.updatedAt)continue;
                try {
                    const snapshot=await captureTeamSnapshot(project,link.device,true,signal,true);
                    snapshot.summary.revision=project.updatedAt;
                    const latest=useCanvasStore.getState();
                    if(signal.aborted)return;
                    if(rev!==dirty.get(id) || latest.openProject(id)?.updatedAt!==project.updatedAt ||
                        (latest.saveStatus[id] && latest.saveStatus[id]!=="saved"))continue;
                    await link.publish(id,snapshot,signal);
                    if(signal.aborted)return;
                    if(rev===dirty.get(id)){
                        dirty.delete(id);
                        synced.set(id,project.updatedAt);
                        try { localStorage.setItem(prefix+id,project.updatedAt); } catch { /* Memory cache still applies. */ }
                    }
                    if(again)break;
                } catch { /* Leave unacknowledged projects eligible for the next pass. */ }
            }
        } finally {
            running=false;
            if(again){again=false;schedule();}
        }
    }
    const stop=useCanvasStore.getState().subscribeSaves(receipt=>{
        if(receipt.status!=="saved")return;
        if(receipt.snapshot){
            dirty.set(receipt.projectId,++serial);
            try {localStorage.removeItem(prefix+receipt.projectId);} catch {}
            schedule();
        } else dirty.delete(receipt.projectId);
    });
    const hydrated=useCanvasStore.subscribe((state,previous)=>{
        if(state.hydrated && (!previous.hydrated || state.projects!==previous.projects))schedule();
    });
    schedule();
    const interval=setInterval(schedule,12000);
    return ()=>{controller.abort();detach();stop();hydrated();clearInterval(interval);clearTimeout(timer);};
}

// The connection belongs to the activated workbench, independent of the current page.
export function DeviceConnection({openBoard}:{openBoard:(id:string)=>Promise<void>}) {
    const managed = useOffice(state=>state.managed);
    const revision = useOffice(state => state.revision);
    const link = useOffice(state => state.link);
    const personal = useOffice(state=>state.personal);
    const paused = useOffice(state => state.paused) || personal!==false;
    const [owner, setOwner] = useState("");
    useEffect(()=>{
        let sequence=0;
        function refresh(){
            if(link&&managed===undefined)return;
            const run=++sequence;
            if(!window.canvas75){useOffice.setState({personal:false});return;}
            void window.canvas75.studio<boolean>("workspace-policy",managed===true).then(enabled=>{
                if(run===sequence)useOffice.setState({personal:enabled===true});
            }).catch(()=>{if(run===sequence)useOffice.setState({personal:false});});
        }
        refresh();
        const off=window.canvas75?.onChange(topic=>{if(topic==="profile")refresh();});
        return ()=>{sequence++;off?.();};
    },[link,managed]);
    useEffect(()=>{
        if(link && personal)return followWorkspace(link,openBoard);
    },[link,personal,openBoard]);
    useEffect(() => {
        if (!owner || paused) return;
        return useCanvasStore.getState().subscribeSaves(receipt => {
            if (receipt.status === "saved" && receipt.snapshot && !isSharing(receipt.projectId) && !useOffice.getState().paused)
                markPending(owner, receipt.projectId);
        });
    }, [owner, paused]);
    useEffect(() => {
        if (!link || paused) return;
        const controller = new AbortController();
        let running = false;
        function flush() {
            if (!link || running || controller.signal.aborted) return;
            running = true;
            void flushPending(link, controller.signal).catch(() => undefined).finally(() => { running = false; });
        }
        const first = setTimeout(flush, 500);
        const repeat = setInterval(flush, 15000);
        return () => { controller.abort(); clearTimeout(first); clearInterval(repeat); };
    }, [link, paused]);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let retry: ReturnType<typeof setTimeout> | undefined;
        useOffice.setState({ link: undefined });
        async function start() {
            const link = await connectDevice(signal, (id, label) => {
                setOwner(id);
                const name = label || localStorage.getItem("canvas75.name." + id);
                if (name) useOffice.setState({ profile: { owner: id, name } });
            });
            signal.throwIfAborted();
            useOffice.setState({ link, status: "online", managed:undefined, personal:undefined });
            await link.listen(profile => {
                if (signal.aborted) return;
                useOffice.setState({ profile });
                if (profile) localStorage.setItem("canvas75.name." + link.owner, profile.name);
                else localStorage.removeItem("canvas75.name." + link.owner);
            },managed=>{
                if(!signal.aborted && useOffice.getState().link===link)useOffice.setState({managed});
            });
        }
        void start().catch(() => undefined).finally(() => {
            if (!signal.aborted) {
                useOffice.setState({ link: undefined, managed:false, status: "offline" });
                retry = setTimeout(resume, 10000);
                void window.canvas75?.studio("verify").catch(() => undefined);
            }
        });
        function resume() {
            if (useOffice.getState().status === "offline") reconnect();
        }
        function preferenceChanged(event: StorageEvent) {
            if (event.key === preference) useOffice.setState({ paused: event.newValue === "1" });
        }
        window.addEventListener("online", resume);
        window.addEventListener("focus", resume);
        window.addEventListener("storage", preferenceChanged);
        return () => {
            clearTimeout(retry);
            controller.abort();
            window.removeEventListener("online", resume);
            window.removeEventListener("focus", resume);
            window.removeEventListener("storage", preferenceChanged);
        };
    }, [revision]);
    if(!personal||!link)return null;
    return <div role="status" style={{position:"fixed",zIndex:40,bottom:5,left:8,pointerEvents:"none",fontSize:11,padding:"2px 8px",borderRadius:6,color:"#ccffdf",background:"#142c23e6"}}>自用设备 · 管理后台可同步、编辑和生成</div>;
}

type DocumentView = Pick<CanvasProject, "nodes" | "title" | "connections">;
export function CanvasSharing({ projectId }: { projectId?: string }) {
    const personal=useOffice(state=>state.personal);
    if(window.canvas75 && personal!==false)return null;
    return <PerCanvasSharing projectId={projectId}/>;
}

function PerCanvasSharing({ projectId }: { projectId?: string }) {
    const [open, setOpen] = useState(false);
    const [sync, setSync] = useState<"waiting" | "saving" | "done" | "failed">("waiting");
    const [info, setInfo] = useState("");
    const [removing, setRemoving] = useState(false);
    const [promptProject, setPromptProject] = useState<string>();
    const includePrompts = !!projectId && promptProject === projectId;
    const { link, status, paused } = useOffice();
    const theme = canvasThemes[useThemeStore(s => s.theme)];
    const visible = (import.meta.env.DEV && import.meta.env.VITE_CANVAS75_DEV === "1") || import.meta.env.VITE_CANVAS75_DESKTOP === "1";
    useEffect(() => {
        setInfo("");
        setSync("waiting");
        if (!visible || !projectId || !link || paused) return;
        const controller = new AbortController();
        const { signal } = controller;
        const activeLink = link;
        const activeId = projectId;
        beginSharing(activeId, controller);
        let retry: ReturnType<typeof setTimeout> | undefined;
        let pending: { source: DocumentView; revision: string } | undefined;
        let publishing = false;
        // Keep only the most recent saved revision while previews are being prepared.
        async function queue(document: DocumentView) {
            clearTimeout(retry);
            pending = { source: document, revision: markPending(activeLink.owner, activeId) };
            if (publishing) return;
            publishing = true;
            while (pending && !signal.aborted && !useOffice.getState().paused) {
                const { source, revision } = pending;
                pending = undefined;
                setSync("saving");
                try {
                    const snapshot = await captureTeamSnapshot(source, activeLink.device, includePrompts, signal);
                    if (pending || signal.aborted || useOffice.getState().paused) continue;
                    await activeLink.publish(activeId, snapshot, signal);
                    if (!signal.aborted) {
                        confirmPending(activeLink.owner, activeId, revision);
                        setSync("done");
                    }
                } catch {
                    if (!signal.aborted && !pending) {
                        setSync("failed");
                        retry = setTimeout(() => {
                            const latest = useCanvasStore.getState();
                            const document = latest.openProject(activeId);
                            if (document && (!latest.saveStatus[activeId] || latest.saveStatus[activeId] === "saved")) void queue(document);
                        }, 15000);
                    }
                }
            }
            publishing = false;
        }
        const store = useCanvasStore.getState();
        const current = store.openProject(projectId);
        if (current && (!store.saveStatus[projectId] || store.saveStatus[projectId] === "saved")) void queue(current);
        const unsubscribe = store.subscribeSaves(receipt => {
            if (receipt.projectId !== projectId) return;
            if (receipt.status === "saved" && receipt.snapshot) void queue(receipt.snapshot);
            else if (receipt.status === "failed") setSync("failed");
        });
        return () => { controller.abort(); clearTimeout(retry); unsubscribe(); };
    }, [visible, projectId, link, paused, includePrompts]);
    if (!visible) return null;
    const label = paused ? "共享已暂停" : status === "offline" ? "本机运行 · 待同步" : status === "connecting" ? "正在连接" :
        !projectId ? "自动共享已开启" : sync === "failed" ? "共享失败" : sync === "saving" ? "正在共享" :
        sync === "done" ? "已共享到管理台" : "等待保存";
    const Icon = paused || !link ? CloudOff : sync === "saving" ? LoaderCircle : Cloud;
    return <>
        <Button variant={projectId ? "ghost" : "outline"} size={projectId ? "sm" : "default"}
            style={projectId ? { color: theme.toolbar.item } : undefined}
            className={projectId ? "h-7 shrink-0 gap-1 px-2 text-xs" : ""}
            title="管理台共享设置" onClick={() => setOpen(true)}>
            <Icon className={sync === "saving" && !paused ? "animate-spin" : ""} />{label}
        </Button>
        {open && <CanvasDialog title="管理台共享设置" width={455} open onClose={() => setOpen(false)}>
            <p className="mt-3 text-sm">{label}{link ? " · 设备 " + link.device : ""}</p>
            <p className="mt-3 text-sm leading-6 text-muted-foreground">管理后台离线时仍可在本机编辑、保存画布。生成需要连接管理后台，恢复连接后自动同步。</p>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">快照包含标题、文本、布局、连线、主图预览和视频封面。不含音视频原件或模型配置。</p>
            {projectId && <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={includePrompts}
                onChange={e => setPromptProject(e.target.checked ? projectId : undefined)} />此次打开期间也共享当前画布的提示词</label>}
            <p className="my-3 text-xs leading-5 text-muted-foreground">暂停对当前浏览器生效，管理台会保留已有快照。撤回只移除当前画布的共享副本。</p>
            <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={removing} onClick={() => { setInfo(""); pauseSharing(!paused); }}>
                    {paused ? "恢复自动共享" : "暂停自动共享"}
                </Button>
                {link && projectId && <Button variant="outline" size="sm" disabled={removing} onClick={async () => {
                    pauseSharing(true); setRemoving(true);
                    try { await link.remove(projectId, new AbortController().signal); setInfo("已暂停共享并撤回当前快照。"); }
                    catch { setInfo("已暂停共享，撤回失败，请检查网络后重试。"); }
                    finally { setRemoving(false); }
                }}>暂停并撤回当前快照</Button>}
                {(status === "offline" || sync === "failed") && <Button variant="outline" size="sm" onClick={reconnect}><RefreshCw />重新连接</Button>}
            </div>
            {info && <p className="mt-3 text-sm" role="status">{info}</p>}
        </CanvasDialog>}
    </>;
}
