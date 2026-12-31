import { useEffect, useRef, useState, type PointerEvent } from "react";
import { GripVertical, Pause, Play, Scan, X } from "lucide-react";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { drawStrip, type Cut } from "@workbench/lib/canvas/video-edit-media";

const round = (time: number) => Math.round(time * 1000) / 1000;
const limit = (value: number) => Math.max(0, Math.min(1, value));
const percent = (value: number) => value * 100 + "%";
const clock = (time: number) => {
    const ticks = Math.round(time * 100);
    return Math.floor(ticks / 6000).toString().padStart(2, "0") + ":" + (ticks % 6000 / 100).toFixed(2).padStart(5, "0");
};
type Edge = "start" | "end";
type Props = {
    original: Blob; preview?: Blob; cut: Cut; duration: number; readOnly: boolean;
    onChange: (cut: Cut) => void; onDuration: (duration: number) => void;
};

export function VideoEditTimeline({ original, preview, cut, duration, readOnly, onChange, onDuration }: Props) {
    const theme = canvasThemes[useThemeStore(s => s.theme)];
    const player = useRef<HTMLVideoElement>(null), strip = useRef<HTMLCanvasElement>(null);
    const [cursor, setCursor] = useState(0), [playing, setPlaying] = useState(false);
    const [drawing, setDrawing] = useState(false), [failed, setFailed] = useState(false);
    const origin = useRef<{ x: number; y: number } | null>(null);
    const drag = useRef<Edge | "playhead" | null>(null);
    const dragOffset = useRef(0);
    const stop = useRef(Infinity);
    const position = useRef(0);
    const media = preview ?? original;
    const { start, end, area } = cut;

    useEffect(() => {
        const video = player.current!;
        const url = URL.createObjectURL(media);
        setFailed(false);
        video.src = url;
        return () => {
            position.current = video.currentTime;
            video.pause();
            video.removeAttribute("src");
            video.load();
            URL.revokeObjectURL(url);
        };
    }, [media]);
    useEffect(() => {
        const controller = new AbortController();
        // A missing thumbnail decoder should not prevent playback or text-only generation.
        void drawStrip(original, strip.current!, controller.signal).catch(() => {});
        return () => controller.abort();
    }, [original]);
    useEffect(() => {
        if (!playing) return;
        const video = player.current!;
        let frame: number;
        function tick() {
            if (video.currentTime >= stop.current) video.pause();
            setCursor(video.currentTime);
            if (!video.paused) frame = requestAnimationFrame(tick);
        }
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [playing]);

    function seek(at: number) {
        const video = player.current!;
        video.pause();
        video.currentTime = at;
        setCursor(at);
    }
    function play(selection: boolean) {
        const video = player.current!;
        if (!selection && !video.paused) return video.pause();
        if (selection) video.currentTime = start;
        stop.current = selection ? end : Infinity;
        void video.play().catch(error => { if (error.name !== "AbortError") setFailed(true); });
    }
    function changeEdge(edge: Edge, at: number) {
        if (readOnly || !Number.isFinite(at) || !duration) return;
        const time = Math.max(0, Math.min(round(at), duration));
        if (edge === "start" ? time >= end : time <= start) return;
        onChange({ ...cut, [edge]: time });
        seek(time);
    }
    function slide(e: PointerEvent<HTMLDivElement>) {
        if (!drag.current || !duration) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const time = limit((e.clientX - rect.left - dragOffset.current) / rect.width) * duration;
        if (drag.current === "playhead") seek(time);
        else changeEdge(drag.current, time);
    }
    function point(e: PointerEvent<HTMLDivElement>) {
        const box = e.currentTarget.getBoundingClientRect();
        return { x: limit((e.clientX - box.left) / box.width), y: limit((e.clientY - box.top) / box.height) };
    }
    const left = percent(start / (duration || 1)), right = percent(1 - end / (duration || 1));
    const button = "inline-flex items-center gap-1 rounded-md px-2 py-1.5 hover:bg-current/5 disabled:opacity-40";
    return <section className="min-w-0 space-y-3 text-xs tabular-nums">
        <div className="relative flex h-[clamp(190px,39vh,435px)] items-center justify-center overflow-hidden rounded-xl"
            style={{ background: theme.canvas.background }}>
            <div className="relative flex max-h-full max-w-full">
                <video ref={player} playsInline className="block max-h-[clamp(190px,39vh,435px)] max-w-full"
                    onLoadedMetadata={e => {
                        const video = e.currentTarget;
                        if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth) return setFailed(true);
                        if (!duration && !preview) onDuration(round(video.duration));
                        video.currentTime = Math.min(position.current || (!duration ? start : 0), video.duration);
                    }}
                    onError={() => setFailed(true)} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
                    onSeeked={e => setCursor(e.currentTarget.currentTime)}
                    onClick={() => play(false)} />
                {!readOnly && (drawing || area) && <div className={"absolute inset-0 touch-none " + (drawing ? "cursor-crosshair" : "pointer-events-none")}
                    onPointerDown={e => {
                        if (e.button !== 0 || !drawing) return;
                        e.currentTarget.setPointerCapture(e.pointerId);
                        player.current?.pause();
                        origin.current = point(e);
                    }}
                    onPointerMove={e => {
                        const first = origin.current;
                        if (!first) return;
                        const p = point(e);
                        const width = Math.abs(first.x - p.x), height = Math.abs(first.y - p.y);
                        if (width && height) onChange({ ...cut, area: { x: Math.min(first.x, p.x), y: Math.min(first.y, p.y), width, height } });
                    }}
                    onLostPointerCapture={() => { origin.current = null; setDrawing(false); }}>
                    {area && <div className="pointer-events-none absolute border-2 border-dashed"
                        style={{ left: percent(area.x), top: percent(area.y), width: percent(area.width), height: percent(area.height),
                            borderColor: theme.canvas.selectionStroke, boxShadow: "0 0 0 100vmax color-mix(in srgb, var(--workbench-elevated-panel) 55%, transparent)" }} />}
                </div>}
            </div>
            {failed && <span role="alert" className="absolute">无法播放此视频，请检查编码格式。</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1">
            <button className={button} onClick={() => play(false)} disabled={!duration} aria-label={playing ? "暂停" : "播放"}>
                {playing ? <Pause size={16} /> : <Play size={16} />}</button>
            <span>{clock(cursor)} <span className="opacity-50">/ {clock(duration)}</span></span>
            <button className={button} onClick={() => play(true)} disabled={!duration}>播放选段</button>
            {!readOnly && <div className="ml-auto flex items-center">
                <button className={button} aria-pressed={drawing} onClick={() => {
                    seek(cursor >= start && cursor < end ? cursor : start);
                    setDrawing(!drawing);
                }} disabled={!duration}><Scan size={15} />{drawing ? "拖动框选，点击取消" : area ? "重新框选" : "框选区域"}</button>
                {area && <button className={button} onClick={() => { setDrawing(false); onChange({ start, end }); }}><X size={14} />清除</button>}
            </div>}
        </div>
        <div className="relative mx-2 h-14 touch-none cursor-crosshair select-none rounded-md" style={{ background: theme.node.fill }}
            onPointerDown={e => {
                if (e.button !== 0 || !duration) return;
                const edge = (e.target as Element).closest<HTMLElement>("[data-edge]")?.dataset.edge;
                drag.current = edge === "start" || edge === "end" ? edge : "playhead";
                const rect = e.currentTarget.getBoundingClientRect();
                dragOffset.current = drag.current === "playhead" ? 0 : e.clientX - rect.left - rect.width * cut[drag.current] / duration;
                e.currentTarget.setPointerCapture(e.pointerId);
                if (drag.current === "playhead") slide(e);
            }} onPointerMove={slide} onLostPointerCapture={() => { drag.current = null; }}>
            <canvas ref={strip} className="absolute inset-0 size-full rounded-md" />
            <div className="absolute inset-y-0 left-0 rounded-l-md opacity-75" style={{ width: left, background: theme.canvas.background }} />
            <div className="absolute inset-y-0 right-0 rounded-r-md opacity-75" style={{ width: right, background: theme.canvas.background }} />
            <div className="absolute inset-y-0 border-y-2" style={{ left, right, borderColor: theme.canvas.selectionStroke }}>
                {!readOnly && (["start", "end"] as const).map(edge =>
                    <div key={edge} data-edge={edge} className={"absolute -inset-y-0.5 grid w-4 cursor-ew-resize place-items-center " +
                        (edge === "start" ? "-left-3 rounded-l" : "-right-3 rounded-r")}
                        style={{ background: theme.canvas.selectionStroke, color: theme.node.panel }}><GripVertical size={13} /></div>)}
            </div>
            <div className="pointer-events-none absolute -inset-y-1 w-0.5 rounded bg-sky-500" style={{ left: percent(limit(cursor / (duration || 1))) }} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
            {(["start", "end"] as const).map(edge => <label className="flex items-center gap-1" key={edge}>
                {edge === "start" ? "开始" : "结束"}
                <input key={cut[edge]} type="number" className="w-[5.5rem] rounded-md border bg-transparent p-1.5"
                    min={0} max={duration} step={0.001} defaultValue={cut[edge]} disabled={readOnly || !duration}
                    onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
                    onBlur={e => { changeEdge(edge, e.currentTarget.valueAsNumber); e.currentTarget.value = String(cut[edge]); }} />秒
            </label>)}
            {!readOnly && <button className={button} onClick={() => { onChange({ ...cut, start: 0, end: duration }); seek(0); }}>全片</button>}
            <strong className="ml-auto">选中 {round(end - start)} 秒</strong>
        </div>
    </section>;
}
