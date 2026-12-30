import { useEffect, useId, useState } from "react";
import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { hasNodeMedia } from "@workbench/lib/media-source";
import { useVideoRuns } from "@workbench/services/api/models/video-progress";
import "./video-generation-overlay.css";

const labels = { submitting: "正在提交", queued: "排队中", generating: "视频生成中", receiving: "正在取回视频", saving: "正在保存" };
type Run = { nodeId: string; taskId?: string; since: number; seconds: number; retrievingSince?: number };

function elapsed(ms: number) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const pad = (n: number) => String(n).padStart(2, "0");
    const hours = Math.floor(seconds / 3600);
    return (hours ? pad(hours) + ":" : "") + pad(Math.floor(seconds / 60) % 60) + ":" + pad(seconds % 60);
}

export function VideoGenerationOverlay({ node, retrievingSince }: { node: ReadonlyCanvasNode; retrievingSince?: number }) {
    const meta = node.metadata;
    const active = meta?.status === "loading" || retrievingSince !== undefined;
    const done = meta?.status === "success" && hasNodeMedia(node);
    const taskId = meta?.tasks?.[0]?.taskId;
    const [run, setRun] = useState<Run | null>(null);

    useEffect(() => {
        if (!active) return;
        const since = Date.now();
        setRun(old => {
            if (old?.nodeId === node.id && (!taskId || old.taskId === taskId) && old.retrievingSince === retrievingSince) return old;
            return { nodeId: node.id, taskId, since: old?.nodeId === node.id && !old.taskId ? old.since : since, seconds: Number(meta?.seconds), retrievingSince };
        });
    }, [active, node.id, taskId, meta?.seconds, retrievingSince]);

    useEffect(() => {
        if (active || !run) return;
        if (!done) { setRun(null); return; }
        // 只有刚才在生成的卡片需要收尾。重新打开已有视频时不重播完成动画。
        const timer = window.setTimeout(() => setRun(null), 1500);
        return () => window.clearTimeout(timer);
    }, [active, done, run]);

    if (!run || run.nodeId !== node.id || (!active && !done)) return null;
    return <GenerationCard run={run} done={done} />;
}

function GenerationCard({ run, done }: { run: Run; done: boolean }) {
    const gradient = useId();
    const snapshot = useVideoRuns(state => run.taskId ? state.runs.get(run.taskId) : undefined);
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        if (done) { setNow(Date.now()); return; }
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [done, run.taskId]);

    const phase = snapshot?.phase ?? "generating";
    const resuming = run.retrievingSince !== undefined;
    const receiving = !done && (phase === "receiving" || (resuming && phase === "generating" && !snapshot?.percent));
    const label = done ? (resuming ? "取回完成" : "生成完成") : resuming && !snapshot ? "正在查询原任务" : receiving ? labels.receiving : labels[phase];
    const time = elapsed(now - (run.retrievingSince ?? snapshot?.startedAt ?? run.since));
    const percent = done ? 100 : receiving ? undefined : snapshot?.percent;
    // 平台有时始终返回 0。用流光表示等待，不能根据耗时推算完成度。
    const measured = percent !== undefined && percent > 0;
    const offset = measured ? 100 - percent : 0;

    return (
        <div className="video-run" data-done={done} data-measured={measured}>
            <div className="video-run__rim" role="progressbar" aria-label={label}
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={measured ? percent : undefined}
                aria-valuetext={(measured ? percent + "%，" : "") + "已用时 " + time}>
                <svg width="100%" height="100%" aria-hidden="true">
                    <defs>
                        <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
                            <stop stopColor="#5dbaef" />
                            <stop offset=".48" stopColor="#45e8d1" />
                            <stop offset="1" stopColor="#a1f8d1" />
                        </linearGradient>
                    </defs>
                    <rect width="100%" height="100%" rx="20" stroke="rgba(163,226,225,.13)" strokeWidth="2" />
                    <rect className="video-run__line" width="100%" height="100%" rx="20" pathLength="100"
                        stroke={done ? "#75edbf" : "url(#" + gradient + ")"} strokeWidth="3.5"
                        strokeDasharray={measured ? "100 100" : "15 85"} strokeDashoffset={offset} />
                    {!done && <rect className="video-run__tip" width="100%" height="100%" rx="20" pathLength="100"
                        stroke="#e4fff9" strokeWidth="4.5" strokeDasharray="0.08 99.92" strokeDashoffset={offset - 100} />}
                </svg>
            </div>
            <div className="video-run__center">
                <svg className="video-run__frames" viewBox="0 0 88 58" fill="none" aria-hidden="true">
                    <rect className="video-run__back" x="19" y="11" width="50" height="36" rx="9" />
                    <rect className="video-run__front" x="19" y="11" width="50" height="36" rx="9" />
                    <rect x="19" y="11" width="50" height="36" rx="9" fill="#143432" stroke="currentColor" strokeWidth="1.8" />
                    {done ? <path d="m35.5 29 5.8 5.8 11.5-12" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.4" />
                        : receiving ? <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.8">
                            <path className="video-run__download" d="M44 17v14m-6-6 6 6 6-6" />
                            <path d="M34 34v4h20v-4" />
                        </g>
                        : <path d="M39 22.5Q39 20.5 41 21.5L52 28Q54 29 52 30L41 36.5Q39 37.5 39 35.5Z" fill="currentColor" />}
                </svg>
                <div className="video-run__label">
                    <span>{label}</span>
                    {measured && <strong>{percent}%</strong>}
                </div>
                <div className="video-run__time">
                    <span>{resuming ? "本次已用" : "已用时"} {time}</span>
                    {run.seconds > 0 && <span className="video-run__duration">{run.seconds} 秒视频</span>}
                </div>
            </div>
        </div>
    );
}
