import { useEffect, useRef, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Copy, Eye, LoaderCircle, RefreshCw, Share2, Users } from "lucide-react";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { CanvasDialog } from "./canvas-dialog";
import { captureTeamSnapshot, type TeamSnapshot } from "./team-snapshot";
import { connectTeam, type Team } from "./team-service";
import { TeamViewer } from "./team-viewer";

// Keep connection codes only in this tab's memory, never in project data or browser preferences.
let currentCode = "";

export function TeamCanvas({ projectId }: { projectId?: string }) {
    const [open, setOpen] = useState(false);
    const theme = canvasThemes[useThemeStore(s => s.theme)];
    if (!import.meta.env.DEV || import.meta.env.VITE_CANVAS75_DEV !== "1") return null;
    return <>
        {projectId ? <Button size="sm" variant="ghost" className="h-7 shrink-0 gap-1 px-2 text-xs" style={{ color: theme.toolbar.item }}
            onClick={() => setOpen(true)} aria-label="团队画布" title="团队画布"><Users /><span className="hidden lg:inline">团队画布</span></Button>
            : <Button variant="outline" onClick={() => setOpen(true)}><Users />团队画布</Button>}
        {open && <TeamPanel key={projectId} projectId={projectId} close={() => setOpen(false)} />}
    </>;
}

function TeamPanel({ projectId, close }: { projectId?: string; close: () => void }) {
    const project = useCanvasStore(s => projectId ? s.openProject(projectId) : null);
    const [code, setCode] = useState(currentCode);
    const [team, setTeam] = useState<Team>();
    const [projectKey, setProjectKey] = useState("");
    const [viewer, setViewer] = useState<TeamSnapshot>();
    const [memberName, setMemberName] = useState("");
    const [filter, setFilter] = useState("");
    const [prompts, setPrompts] = useState(false);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");
    const [problem, setProblem] = useState("");
    const [confirm, setConfirm] = useState("");
    const active = useRef<AbortController | null>(null);

    async function run(job: (signal: AbortSignal) => Promise<void>) {
        if (active.current) return;
        const controller = new AbortController();
        active.current = controller;
        setBusy(true); setMessage(""); setProblem(""); setConfirm("");
        try { await job(controller.signal); }
        catch (error) {
            if (!controller.signal.aborted) setProblem(error instanceof Error ? error.message : "操作失败，请重试。");
        } finally {
            if (active.current === controller) { active.current = null; setBusy(false); }
        }
    }
    async function refresh(signal: AbortSignal) {
        try {
            const next = await connectTeam(code, signal);
            const key = projectId ? await next.projectKey(projectId) : "";
            signal.throwIfAborted();
            currentCode = code.trim();
            setProjectKey(key); setTeam(next);
        } catch (error) {
            if (!signal.aborted) setTeam(undefined);
            throw error;
        }
    }
    useEffect(() => {
        if (currentCode) void run(refresh);
        return () => { active.current?.abort(); active.current = null; };
        // Reconnect only on opening the dialog, never on editing a code.
    }, []);

    const items = team?.items.filter(item => !filter || item.id.startsWith(filter + ".")) ?? [];
    const shared = team?.items.some(item => item.id === projectKey);
    const authors = new Map(team?.members.map(m => [m.id, m.name]));
    if (team) authors.set(team.owner, team.name);
    return <CanvasDialog title={viewer ? "查看团队画布" : "团队画布"} open onClose={close} width={viewer ? 1240 : team ? 800 : 480}>
        {viewer ? <TeamViewer snapshot={viewer} back={() => setViewer(undefined)} /> : <>
            {!team ? <form className="space-y-4 pt-2" onSubmit={e => { e.preventDefault(); void run(refresh); }}>
                <p className="text-sm leading-6 text-muted-foreground">管理员在主机上双击「启动团队查看.cmd」，用窗口中的管理员连接码进入。成员使用管理员发来的个人邀请码。</p>
                <Input type="password" autoComplete="off" spellCheck={false} placeholder="粘贴连接码或邀请码" aria-label="连接码或邀请码" value={code}
                    onChange={e => setCode(e.target.value)} disabled={busy} />
                <p className="text-xs text-muted-foreground">仅限可信办公局域网。连接码只在当前页面保留，连接后不会自动上传画布。</p>
                <Button className="w-full" type="submit" disabled={busy || !code.trim()}>连接团队</Button>
            </form> : <>
                <div className="flex flex-wrap items-center gap-2 border-b pb-3 text-sm">
                    <span className="mr-auto flex min-w-0 items-center gap-2"><span className="size-2 shrink-0 rounded-full bg-emerald-500" />
                        <span className="truncate">{team.admin ? "管理员 · 本机" : team.name + " · 仅查看自己的共享"}</span></span>
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(refresh)}><RefreshCw />刷新</Button>
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
                        currentCode = ""; setCode(""); setTeam(undefined); setFilter(""); setMessage(""); setProblem(""); setPrompts(false); setConfirm(""); setMemberName("");
                    }}>退出连接</Button>
                </div>
                {team.admin && <details className="mt-3 rounded-lg border px-4 py-3">
                    <summary className="cursor-pointer text-sm font-medium">成员管理 · {team.members.length} 人</summary>
                    <form className="my-3 flex gap-2" onSubmit={e => {
                        e.preventDefault();
                        void run(async signal => {
                            await team.saveMember({ name: memberName.trim() }, signal);
                            setMemberName(""); await refresh(signal);
                            setMessage("成员已添加，点击复制邀请码后单独发给本人。");
                        });
                    }}>
                        <Input placeholder="成员姓名" aria-label="成员姓名" value={memberName} disabled={busy} onChange={e => setMemberName(e.target.value)} />
                        <Button type="submit" disabled={busy || !memberName.trim()}>添加成员</Button>
                    </form>
                    <p className="mb-2 text-xs text-muted-foreground">邀请码代表该成员身份。停用会阻止后续访问和发布，已有快照仍保留在主机。</p>
                    <div className="max-h-48 overflow-auto">
                        {team.members.map(m => <div key={m.id} className="flex items-center gap-2 border-t py-2 text-sm">
                            <button type="button" className="mr-auto truncate hover:underline" onClick={() => setFilter(m.id)}>{m.name}</button>
                            {m.active ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => {
                                await navigator.clipboard.writeText(m.invite);
                                setMessage("已复制 " + m.name + " 的邀请码，请单独发给本人。");
                            })}><Copy />复制邀请码</Button> : <span className="text-muted-foreground">已停用</span>}
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async signal => {
                                await team.saveMember({ id: m.id, active: !m.active }, signal);
                                await refresh(signal);
                            })}>{m.active ? "停用" : "启用"}</Button>
                        </div>)}
                    </div>
                </details>}
                {project && <section className="mt-4 rounded-lg bg-muted/60 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 flex-1 truncate font-medium">{project.title} · {project.nodes.length} 个节点</span>
                        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={prompts} onChange={e => setPrompts(e.target.checked)} disabled={busy} />包含提示词</label>
                        <Button size="sm" disabled={busy} onClick={() => void run(async signal => {
                            const snapshot = await captureTeamSnapshot(project, team.name, prompts, signal);
                            await team.publish(project.id, snapshot, signal);
                            setMessage("已发布当前画布快照。" + (snapshot.summary.missing ? snapshot.summary.missing + " 个节点缺少预览。" : ""));
                            setFilter(""); await refresh(signal);
                        })}><Share2 />{shared ? "更新快照" : "发布当前画布"}</Button>
                    </div>
                    <p className="mt-2 text-xs leading-5 text-muted-foreground">仅你和管理员可查看。发布当前画布的标题、布局、连线、文本、图片预览和视频封面。再次发布会替换上次快照，后续编辑不会自动同步。</p>
                </section>}
                <div className="mb-2 mt-5 flex items-center justify-between gap-2 text-sm font-medium">
                    共享快照 · {items.length}
                    {team.admin && <select className="max-w-48 rounded border bg-background p-1 text-sm text-foreground" aria-label="按成员筛选" value={filter} onChange={e => setFilter(e.target.value)}>
                        <option value="">所有成员</option>{Array.from(authors, ([id, name]) => <option key={id} value={id}>{name}</option>)}
                    </select>}
                </div>
                <div className="max-h-[38dvh] overflow-auto">
                    {!items.length && <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">还没有共享快照。打开画布，在顶部「团队画布」里发布。</div>}
                    {items.map(item => <div className="flex flex-wrap items-center gap-2 border-t py-3" key={item.id}>
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{item.summary?.title ?? "快照损坏，请重新发布"}</p>
                            <p className="truncate text-xs text-muted-foreground">{authors.get(item.id.split(".")[0])} · {item.summary?.count ?? 0} 个节点 · {new Date(item.updated).toLocaleString("zh-CN")}</p>
                        </div>
                        {confirm === item.id ? <>
                            <Button disabled={busy} variant="ghost" size="sm" onClick={() => setConfirm("")}>取消</Button>
                            <Button disabled={busy} variant="destructive" size="sm" onClick={() => void run(async signal => {
                                await team.remove(item.id, signal); await refresh(signal); setMessage("已撤回快照，个人画布未改动。");
                            })}>确认撤回</Button>
                        </> : <>
                            <Button size="sm" variant="outline" disabled={busy || !item.summary} onClick={() => void run(async signal => {
                                const snapshot = await team.view(item.id, signal);
                                setViewer({ ...snapshot, summary: { ...snapshot.summary, name: authors.get(item.id.split(".")[0]) || "成员" } });
                            })}><Eye />查看</Button>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(item.id)}>撤回</Button>
                        </>}
                    </div>)}
                </div>
            </>}
            {busy && <p role="status" className="mt-3 flex items-center gap-2 text-sm"><LoaderCircle className="size-4 animate-spin" />处理中…</p>}
            {message && <p role="status" className="mt-3 text-sm">{message}</p>}
            {problem && <p role="alert" className="mt-3 text-sm text-destructive">{problem}</p>}
        </>}
    </CanvasDialog>;
}
