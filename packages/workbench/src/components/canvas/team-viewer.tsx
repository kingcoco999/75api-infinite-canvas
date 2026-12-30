import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { ArrowLeft, Maximize, Minus, Plus, Video } from "lucide-react";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import type { TeamSnapshot } from "./team-snapshot";

const labels = { image: "图片", video: "视频封面", audio: "音频", text: "文本", group: "分组", other: "插件" };

export function TeamViewer({ snapshot, back }: { snapshot: TeamSnapshot; back: () => void }) {
    const { nodes, links, summary } = snapshot;
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const area = useRef<HTMLDivElement>(null);
    const [selected, select] = useState<TeamSnapshot["nodes"][number]>();
    const [view, setView] = useState({ x: 0, y: 0, k: 1 });
    const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
    const fit = useCallback(() => {
        const box = area.current;
        if (!box || !nodes.length) return;
        let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
        for (const n of nodes) {
            x = Math.min(x, n.x); y = Math.min(y, n.y);
            right = Math.max(right, n.x + n.width); bottom = Math.max(bottom, n.y + n.height);
        }
        const k = Math.min(1, box.clientWidth / (right - x + 80), box.clientHeight / (bottom - y + 80));
        setView({ x: (box.clientWidth - (right + x) * k) / 2, y: (box.clientHeight - (bottom + y) * k) / 2, k });
    }, [nodes]);
    useLayoutEffect(() => {
        fit();
        const observer = new ResizeObserver(fit);
        observer.observe(area.current!);
        return () => observer.disconnect();
    }, [fit]);
    function zoom(factor: number, x = area.current!.clientWidth / 2, y = area.current!.clientHeight / 2) {
        setView(prev => {
            const k = Math.max(Math.min(prev.k, 0.01), Math.min(5, prev.k * factor));
            return { k, x: x - (x - prev.x) * k / prev.k, y: y - (y - prev.y) * k / prev.k };
        });
    }
    return <>
        <div className="mb-3 flex flex-wrap items-center gap-1">
            <Button size="sm" variant="outline" onClick={back}><ArrowLeft />返回</Button>
            <span className="mx-2 min-w-0 flex-1 truncate text-sm">{summary.name} · {summary.title} · 只读快照</span>
            <Button variant="ghost" size="icon" aria-label="缩小" onClick={() => zoom(0.8)}><Minus /></Button>
            <Button variant="ghost" size="sm" onClick={fit}><Maximize />适应画布</Button>
            <Button variant="ghost" size="icon" aria-label="放大" onClick={() => zoom(1.25)}><Plus /></Button>
        </div>
        <div className="flex h-[68dvh] flex-col gap-3 sm:flex-row">
            <div ref={area} className="relative min-h-0 min-w-0 flex-1 touch-none select-none overflow-hidden rounded-lg cursor-grab active:cursor-grabbing"
                style={{ backgroundColor: theme.canvas.background, backgroundImage: `radial-gradient(${theme.canvas.dot} 1px, transparent 1px)`, backgroundSize: "22px 22px" }}
                onWheel={e => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top);
                }}
                onPointerDown={e => {
                    if (e.button !== 0) return;
                    drag.current = { x: e.clientX, y: e.clientY, left: view.x, top: view.y, moved: false };
                }}
                onPointerMove={e => {
                    const d = drag.current;
                    if (!d || !(e.buttons & 1)) return;
                    const dx = e.clientX - d.x, dy = e.clientY - d.y;
                    if (!d.moved && Math.hypot(dx, dy) < 4) return;
                    d.moved = true;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setView({ x: d.left + dx, y: d.top + dy, k: view.k });
                }}
                onPointerCancel={() => { drag.current = null; }}
                onPointerUp={() => { drag.current = null; }}>
                {!nodes.length && <div className="grid h-full place-items-center text-sm">空画布</div>}
                <div className="absolute origin-top-left" style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.k})` }}>
                    <svg width="1" height="1" className="pointer-events-none absolute overflow-visible" fill="none" stroke={theme.node.muted}>
                        {links.map(([from, to], i) => {
                            const a = nodes[from], b = nodes[to];
                            if (!a || !b) return null;
                            const x = a.x + a.width, y = a.y + a.height / 2, end = b.y + b.height / 2, bend = Math.max(60, Math.abs(b.x - x) / 2);
                            return <path key={i} vectorEffect="non-scaling-stroke" d={`M${x},${y} C${x + bend},${y} ${b.x - bend},${end} ${b.x},${end}`} />;
                        })}
                    </svg>
                    {nodes.map((n, i) => <button key={i} type="button" aria-label={n.title || labels[n.kind]} className="absolute grid cursor-pointer place-items-center overflow-hidden rounded-xl border text-left"
                        onClick={() => select(n)}
                        style={{ left: n.x, top: n.y, width: n.width, height: n.height, zIndex: n.kind === "group" ? 0 : 1,
                            borderColor: selected === n ? theme.node.activeStroke : theme.node.stroke, color: theme.node.text,
                            background: n.kind === "group" ? theme.canvas.selectionFill : theme.node.fill }}>
                        {n.preview ? <img draggable={false} className="absolute size-full object-contain" src={n.preview} alt="" /> :
                            <span className="whitespace-pre-wrap break-all p-3">{n.text || n.title || labels[n.kind]}</span>}
                        {n.kind === "video" && <span className="absolute left-2 top-2 rounded p-1" style={{ background: theme.toolbar.panel }}><Video /></span>}
                    </button>)}
                </div>
            </div>
            <aside className="max-h-40 overflow-auto break-words rounded-lg bg-muted/50 p-4 text-sm sm:max-h-full sm:w-64">
                {selected ? <>
                    <p className="text-xs text-muted-foreground">{labels[selected.kind]}</p>
                    <p className="my-2 break-all font-medium">{selected.title}</p>
                    {selected.preview && <img className="w-full rounded" src={selected.preview} alt={selected.title} />}
                    {selected.text && <p className="whitespace-pre-wrap break-all">{selected.text}</p>}
                    {selected.prompt && <><p className="mb-1 mt-4 text-xs text-muted-foreground">提示词</p><p className="whitespace-pre-wrap break-all">{selected.prompt}</p></>}
                </> : <>
                    <p>{nodes.length} 个节点 · {links.length} 条连线</p>
                    <p className="mt-3 text-muted-foreground">拖动平移，滚轮缩放。点击节点查看详情。</p>
                    <p className="mt-3 text-muted-foreground">{summary.prompts ? "包含提示词" : "未共享提示词"}。视频仅显示封面。</p>
                    {summary.missing > 0 && <p className="mt-3">{summary.missing} 个节点缺少预览。</p>}
                </>}
            </aside>
        </div>
    </>;
}
