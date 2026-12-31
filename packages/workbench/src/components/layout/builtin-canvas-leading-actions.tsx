import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@infinite-canvas/plugin-sdk/ui/tooltip";
import { ArrowLeft, Check, ChevronDown, LoaderCircle, Menu, PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import type { PluginContext } from "@infinite-canvas/plugin-sdk";
import type { ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";
import { applicationActions } from "@infinite-canvas/plugin-sdk/builtin";
import { CanvasMenuContent } from "@workbench/components/canvas/canvas-menu-content";
import { CanvasSharing } from "@workbench/components/canvas/team-canvas";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { useCanvasGroups } from "@workbench/hooks/use-canvas-groups";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { createCanvasPage } from "@workbench/lib/canvas/project-actions";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { builtinPlugin } from "@workbench/lib/plugins/registry";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { useCanvasSidePanelStore } from "@workbench/stores/use-canvas-side-panel-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";

type CanvasActionProps = { ctx: PluginContext; canvasScope: ScopeBinding };

let registered = false;
export function registerBuiltinCanvasLeadingActions() {
    if (registered) return;
    registered = true;
    builtinPlugin.extensions.contribute(applicationActions, {
        id: "builtin:canvas-leading-actions",
        value: {
            transform: ({ ctx, target, items }) => {
                if (target.region !== "canvas-leading") return [...items];
                const canvasScope = target.canvasScope!;
                return [
                    { id: "builtin:project-title", type: "content", title: "项目名称与画布切换", content: <CanvasProjectTitle ctx={ctx} canvasScope={canvasScope} /> },
                    { id: "builtin:side-panel", type: "content", title: "画布面板", content: <CanvasSidePanelAction ctx={ctx} canvasScope={canvasScope} /> },
                    { id: "builtin:project-menu", type: "content", title: "画布菜单", content: <CanvasProjectMenu ctx={ctx} canvasScope={canvasScope} /> },
                    { id: "builtin:canvas-sharing", type: "content", title: "管理台共享状态", content: <CanvasSharing projectId={canvasScope.projectId} /> },
                    ...items,
                ];
            },
        },
    });
}

function CanvasSidePanelAction({ ctx, canvasScope }: CanvasActionProps) {
    const open = useCanvasSidePanelStore((state) => state.panelOpen);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return <TooltipProvider delayDuration={200} skipDelayDuration={0}><Tooltip><TooltipTrigger asChild>
        <button
            type="button"
            onClick={() => {
                const panel = useCanvasSidePanelStore.getState();
                if (panel.panelOpen) panel.closePanel();
                else panel.openPanel();
            }}
            aria-label={open ? "收起面板" : "展开面板"}
            className="grid size-7 shrink-0 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10"
            style={{ color: theme.node.text }}
        >
            {open ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
        </button>
    </TooltipTrigger><TooltipContent side="bottom">{open ? "收起面板" : "展开面板"}</TooltipContent></Tooltip></TooltipProvider>;
}

function CanvasProjectMenu({ ctx, canvasScope }: CanvasActionProps) {
    const [menuOpen, setMenuOpen] = useState(false);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useLayoutEffect(() => {
        const close = () => setMenuOpen(false);
        ctx.signal.addEventListener("abort", close, { once: true });
        return () => ctx.signal.removeEventListener("abort", close);
    }, [ctx.signal]);
    return <Popover
        open={menuOpen}
        onOpenChange={(open) => { if (!open || !ctx.signal.aborted && !canvasScope.signal.aborted) setMenuOpen(open); }}>
        <PopoverTrigger asChild>
            <button type="button" className="grid size-7 shrink-0 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.text }} aria-label="打开画布菜单">
                <Menu className="size-4" />
            </button>
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={4} aria-label="画布菜单" data-canvas-shortcuts-ignore className="z-[1000] w-auto max-w-[calc(100vw_-_16px)] rounded-xl border p-1.5 shadow-lg" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }}>
            <CanvasMenuContent target={{ location: "canvas.projectMenu" }} items={[]} onClose={() => setMenuOpen(false)} />
        </PopoverContent>
    </Popover>;
}

function CanvasProjectTitle({ ctx, canvasScope }: CanvasActionProps) {
    const projectId = canvasScope.projectId!;
    const project = useCanvasGroups().find((group) => group.pages.some((page) => page.id === projectId));
    const rootId = project?.id ?? projectId;
    const navigate = useNavigate();
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const switching = useRef(false);
    const saveStatus = useCanvasStore((state) => state.saveStatus[projectId]);
    const { scope, renameProject } = useCanvasProjectActions(`canvas-title:${projectId}`, ctx.signal);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const titleRef = useRef<HTMLDivElement>(null);
    const edit = useRef<{ title: string; pending: boolean } | null>(null);
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState("");
    const finishEditing = useCallback(async () => {
        const record = edit.current;
        if (!record || record.pending || ctx.signal.aborted) return;
        record.pending = true;
        const saved = await renameProject(rootId, record.title);
        if (edit.current !== record || ctx.signal.aborted || scope?.signal.aborted) return;
        record.pending = false;
        if (saved) {
            edit.current = null;
            setEditing(false);
        }
    }, [ctx.signal, rootId, renameProject, scope]);
    useEffect(() => {
        if (!editing) return;
        const close = (event: PointerEvent) => {
            if (!titleRef.current?.contains(event.target as Node)) void finishEditing();
        };
        document.addEventListener("pointerdown", close, true);
        return () => document.removeEventListener("pointerdown", close, true);
    }, [editing, finishEditing]);
    if (!project) return null;
    const active = project.pages.findIndex((page) => page.id === projectId);
    const changePage = async (target: { kind: "library" } | { kind: "new" } | { kind: "page"; id: string }) => {
        if (switching.current || ctx.signal.aborted || canvasScope.signal.aborted) return;
        if (target.kind === "page" && target.id === projectId) { setOpen(false); return; }
        switching.current = true;
        setBusy(true);
        const signal = AbortSignal.any([ctx.signal, canvasScope.signal]);
        try {
            const store = useCanvasStore.getState();
            await Promise.all([...new Set([projectId, rootId])].map((id) => store.flush(id)));
            if (signal.aborted) return;
            if (target.kind === "library") { navigate("/canvas"); return; }
            const id = target.kind === "new" ? await createCanvasPage(projectId, signal) : target.id;
            if (signal.aborted) return;
            if (!store.openProject(id)) {
                toast.error("这张画布已不可用。", workbenchMessageOptions.error);
                return;
            }
            await store.flush(id);
            if (signal.aborted) return;
            setOpen(false);
            navigate("/canvas/" + encodeURIComponent(id), { replace: true });
        } catch (error) {
            if (!signal.aborted) {
                console.error("[canvas] switch page", error);
                toast.error("画布保存失败，已留在当前画布，请重试。", workbenchMessageOptions.error);
            }
        } finally {
            switching.current = false;
            if (!signal.aborted) setBusy(false);
        }
    };
    return <div ref={titleRef} className="flex min-w-0 items-center gap-2 whitespace-nowrap" data-canvas-shortcuts-ignore>
        <button type="button" aria-label="返回画布列表" title="返回画布列表" disabled={busy} onClick={() => void changePage({ kind: "library" })}
            className="grid size-7 shrink-0 place-items-center rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10">
            <ArrowLeft className="size-[18px]" />
        </button>
        {editing ? <input
            autoFocus
            value={draft}
            onChange={(event) => {
                if (ctx.signal.aborted) return;
                edit.current = { title: event.target.value, pending: false };
                setDraft(event.target.value);
            }}
            onBlur={() => { void finishEditing(); }}
            onKeyDown={(event) => {
                if (ctx.signal.aborted) return;
                if (event.key === "Enter") void finishEditing();
                if (event.key === "Escape") { edit.current = null; setEditing(false); }
            }}
            className="min-w-0 max-w-[280px] bg-transparent p-0 text-left text-lg font-semibold tracking-normal outline-none"
            style={{ color: theme.node.text }}
        /> : <button
            type="button"
            className="max-w-[280px] truncate border-b border-dashed border-transparent text-left text-lg font-semibold tracking-normal transition hover:border-current"
            onDoubleClick={() => {
                if (ctx.signal.aborted) return;
                edit.current = { title: project.title, pending: false };
                setDraft(project.title);
                setEditing(true);
            }}
            title={`${project.title || "未命名画布"} · 双击修改项目名称`}
        >
            {project.title || "未命名画布"}
        </button>}
        <span aria-hidden className="h-4 w-px shrink-0" style={{ backgroundColor: theme.toolbar.border }} />
        <Popover open={open} onOpenChange={(next) => {
            if (!next || !ctx.signal.aborted && !canvasScope.signal.aborted) setOpen(next);
        }}>
            <PopoverTrigger asChild>
                <button type="button" className="flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                    aria-label={`选择画布，当前画布${active + 1}`} style={{ backgroundColor: open ? theme.toolbar.activeBg : undefined }}>
                    画布{active + 1}
                    <ChevronDown className={`size-3.5 opacity-70 motion-safe:transition-transform ${open ? "rotate-180" : ""}`} />
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" sideOffset={10} aria-label="选择画布" data-canvas-shortcuts-ignore
                className="z-[1000] flex w-[216px] max-w-[calc(100vw_-_16px)] flex-col gap-0.5 rounded-xl border-0 p-1.5 shadow-lg"
                style={{ backgroundColor: theme.node.panel, color: theme.node.text, maxHeight: "var(--radix-popover-content-available-height)" }}
                onOpenAutoFocus={(event) => {
                    const selected = (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[aria-current="page"]');
                    if (selected) { event.preventDefault(); selected.focus(); }
                }}>
                <div className="flex shrink-0 items-center justify-between pl-1.5">
                    <span className="text-xs" style={{ color: theme.node.muted }}>选择画布</span>
                    <button type="button" aria-label="新建画布" title="新建画布" disabled={busy} onClick={() => void changePage({ kind: "new" })}
                        className="grid size-7 place-items-center rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10">
                        {busy ? <LoaderCircle className="size-4 motion-safe:animate-spin" /> : <Plus className="size-4" />}
                    </button>
                </div>
                <div className="min-h-0 max-h-[50vh] overflow-y-auto overscroll-contain" onWheel={(event) => event.stopPropagation()}>
                    {project.pages.map((page, index) => (
                        <button key={page.id} type="button" disabled={busy} aria-current={index === active ? "page" : undefined}
                            onClick={() => void changePage({ kind: "page", id: page.id })}
                            className="flex h-9 w-full items-center justify-between rounded-lg px-2 text-sm transition hover:bg-black/5 focus-visible:bg-black/5 focus-visible:outline-none dark:hover:bg-white/10 dark:focus-visible:bg-white/10">
                            画布{index + 1}
                            {index === active && <span aria-hidden className="grid size-3.5 place-items-center rounded-full bg-amber-400 text-amber-950"><Check className="size-2.5" strokeWidth={3} /></span>}
                        </button>
                    ))}
                </div>
            </PopoverContent>
        </Popover>
        {saveStatus ? <span role="status" className={`shrink-0 text-xs opacity-60 ${saveStatus === "saved" ? "hidden xl:inline" : ""}`}>{{ saved: "已保存", pending: "待保存", saving: "保存中", error: "未保存" }[saveStatus]}</span> : null}
    </div>;
}
