import { useState, type MouseEvent } from "react";
import { ChevronDown, Columns3, Grid2x2, LayoutGrid, Rows3 } from "lucide-react";
import { toast } from "sonner";
import type { PluginMenuItemContentProps } from "@infinite-canvas/plugin-sdk";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { arrangeMedia, selectedMedia } from "@workbench/lib/canvas/arrange-media";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";

const hover = "rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/10";

export function ArrangeMediaMenu({ canvas, target, theme }: PluginMenuItemContentProps) {
    const [open, setOpen] = useState(false);
    const [preview, setPreview] = useState<{ columns: number; rows: number } | null>(null);
    const [busy, setBusy] = useState(false);
    if (target.location !== "canvas.selectionToolbar") return null;
    const ids = new Set(target.nodeIds);
    const count = selectedMedia(canvas.getNodes(), ids).length;
    if (count < 2) return null;
    const automatic = Math.ceil(Math.sqrt(count));
    const columns = preview?.columns ?? automatic;
    const rows = preview?.rows ?? Math.ceil(count / columns);
    const gridWidth = Math.min(8, count);
    const gridHeight = Math.min(6, count);

    async function apply(cols: number) {
        if (busy) return;
        setBusy(true);
        try {
            const current = canvas.getSelectedIds();
            if (current.length !== ids.size || current.some(id => !ids.has(id))) return;
            const ops = arrangeMedia(canvas.getNodes(), ids, cols);
            if (ops.length) await canvas.transact(ops);
            setOpen(false);
        } catch (error) {
            if (!canvas.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
        } finally {
            setBusy(false);
        }
    }

    function cell(event: MouseEvent<HTMLButtonElement>) {
        const box = event.currentTarget.getBoundingClientRect();
        const x = (event.clientX - box.left) / box.width;
        const y = (event.clientY - box.top) / box.height;
        if (x < 0 || x >= 1 || y < 0 || y >= 1) return null;
        return { columns: Math.floor(x * gridWidth) + 1, rows: Math.floor(y * gridHeight) + 1 };
    }

    return (
        <Popover open={open} onOpenChange={next => { setOpen(next); setPreview(null); }}>
            <PopoverTrigger asChild>
                <button type="button" className={`mr-1.5 flex h-9 items-center gap-2 whitespace-nowrap px-2.5 data-[state=open]:bg-black/5 dark:data-[state=open]:bg-white/10 ${hover}`}>
                    <Grid2x2 className="size-4" />规整排列<ChevronDown className="size-3.5 opacity-70" />
                </button>
            </PopoverTrigger>
            <PopoverContent side="top" sideOffset={12} collisionPadding={12} aria-label="规整排列" data-canvas-no-zoom data-canvas-shortcuts-ignore
                className="w-[248px] select-none rounded-2xl p-2 text-sm shadow-xl"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}>
                <button type="button" className={`flex h-10 w-full items-center gap-2.5 px-2.5 ${hover}`} disabled={busy} onClick={() => void apply(automatic)}>
                    <LayoutGrid className="size-4" />自动排列
                    <span className="ml-auto text-xs tabular-nums" style={{ color: theme.node.muted }}>{automatic} 列 × {Math.ceil(count / automatic)} 行</span>
                </button>
                <div className="grid grid-cols-2">
                    <button type="button" className={`flex h-9 items-center gap-2.5 px-2.5 ${hover}`} disabled={busy} onClick={() => void apply(count)}><Columns3 className="size-4" />横向一排</button>
                    <button type="button" className={`flex h-9 items-center gap-2.5 px-2.5 ${hover}`} disabled={busy} onClick={() => void apply(1)}><Rows3 className="size-4" />纵向一列</button>
                </div>
                <div className="mx-2 mt-1.5 border-t pt-3" style={{ borderColor: theme.toolbar.border }}>
                    <div className="mb-2 flex items-center justify-between text-xs">
                        <span style={{ color: theme.node.muted }}>拖选网格 · {count} 项</span>
                        <span className="font-medium tabular-nums" aria-live="polite">{columns} 列 × {rows} 行</span>
                    </div>
                    <button type="button" aria-label="拖选网格，也可用方向键选择，回车排列" disabled={busy}
                        className="grid w-full touch-none cursor-crosshair rounded-md" style={{ gridTemplateColumns: `repeat(${gridWidth}, 1fr)` }}
                        onPointerDown={event => {
                            if (event.button !== 0) return;
                            event.currentTarget.setPointerCapture(event.pointerId);
                            setPreview(cell(event));
                        }}
                        onPointerMove={event => {
                            const next = cell(event);
                            if (next?.columns !== preview?.columns || next?.rows !== preview?.rows) setPreview(next);
                        }}
                        onPointerLeave={() => setPreview(null)}
                        onPointerCancel={() => setPreview(null)}
                        onClick={event => {
                            const choice = event.detail === 0 ? columns : cell(event)?.columns;
                            if (choice) void apply(choice);
                        }}
                        onKeyDown={event => {
                            if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
                            event.preventDefault();
                            const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
                            const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
                            const size = Math.min(count, Math.max(1, (horizontal ? columns : rows) + step));
                            setPreview(horizontal ? { columns: size, rows: Math.ceil(count / size) } : { columns: Math.ceil(count / size), rows: size });
                        }}>
                        {Array.from({ length: gridWidth * gridHeight }, (_, i) => {
                            const x = i % gridWidth, y = Math.floor(i / gridWidth);
                            const selected = x < columns && y < rows;
                            const filled = selected && y * columns + x < count;
                            const color = theme.node.activeStroke;
                            return <span key={i} className="pointer-events-none m-0.5 h-5 rounded-[4px] border" style={{
                                borderColor: selected ? color : theme.node.stroke,
                                background: filled ? `color-mix(in srgb, ${color} 28%, transparent)` : theme.node.fill,
                            }} />;
                        })}
                    </button>
                    <div className="mb-1 mt-2 text-xs" style={{ color: theme.node.muted }}>
                        {columns * rows < count ? `剩余 ${count - columns * rows} 项自动换行，共 ${Math.ceil(count / columns)} 行`
                            : columns * rows > count ? `末尾 ${columns * rows - count} 格留空` : "点击或拖选，松开后排列"}
                    </div>
                    {count > gridWidth && (
                        <form className="mt-2 flex items-center justify-between gap-2 border-t py-1.5 text-xs" style={{ borderColor: theme.toolbar.border }}
                            onSubmit={event => {
                                event.preventDefault();
                                void apply(Number(new FormData(event.currentTarget).get("columns")));
                            }}>
                            <label className="flex items-center gap-2">自定列数
                                <input name="columns" type="number" min={1} max={count} required defaultValue={automatic}
                                    className="w-16 rounded-md border bg-transparent px-2 py-1 tabular-nums" style={{ borderColor: theme.toolbar.border }} />
                            </label>
                            <button type="submit" className={`px-3 py-1.5 font-medium ${hover}`} disabled={busy}>排列</button>
                        </form>
                    )}
                </div>
            </PopoverContent>
        </Popover>
    );
}
