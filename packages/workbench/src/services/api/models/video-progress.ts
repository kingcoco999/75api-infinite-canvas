import { create } from "zustand";
import type { ModelTask } from "@infinite-canvas/shared/model-http";

type VideoRun = {
    startedAt: number;
    updatedAt: number;
    phase: "submitting" | "receiving" | NonNullable<ModelTask["videoProgress"]>["phase"];
    percent?: number;
};

// 只缓存轻量的显示信息。进度变化既不触发画布自动保存，也不进入撤销栈。
type Retrieval = { since: number };
export const useVideoRuns = create<{ runs: Map<string, VideoRun>; retrieving: Map<string, Retrieval> }>(
    () => ({ runs: new Map(), retrieving: new Map() }),
);

// 恢复查询时节点上仍可能保存着上一次的错误。按任务编号临时遮住它，不改项目内容。
export function beginVideoRetrieval(taskId: string) {
    const ticket = { since: Date.now() };
    useVideoRuns.setState(state => ({ retrieving: new Map(state.retrieving).set(taskId, ticket) }));
    return () => {
        const { retrieving } = useVideoRuns.getState();
        if (retrieving.get(taskId) !== ticket) return;
        const next = new Map(retrieving);
        next.delete(taskId);
        useVideoRuns.setState({ retrieving: next });
    };
}

export function observeVideoRun(task: ModelTask) {
    if (task.action !== "video" || task.target?.page !== "canvas") return;
    const { taskId, createdAt, updatedAt, videoProgress, status } = task;
    const { runs } = useVideoRuns.getState();
    const last = runs.get(taskId);
    if (last && updatedAt < last.updatedAt) return;
    const next = new Map(runs);
    next.delete(taskId);
    if (status === "running" || status === "completed") {
        const phase = status === "completed" ? "saving" : videoProgress?.phase === "saving" ? "receiving"
            : videoProgress?.phase ?? (task.upstream ? "generating" : "submitting");
        const percent = status === "completed" ? 99 : videoProgress?.percent;
        if (last?.updatedAt === updatedAt && last.phase === phase && last.percent === percent) return;
        next.set(taskId, { startedAt: createdAt, updatedAt, phase, percent });
        // 虚拟画布会卸载屏幕外的节点，保留最近的任务便于移回视野时恢复显示。
        if (next.size > 256) next.delete(next.keys().next().value!);
    } else if (!last) return;
    useVideoRuns.setState({ runs: next });
}
