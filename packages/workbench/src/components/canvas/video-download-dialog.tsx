import { useLayoutEffect, useState, type FormEvent } from "react";
import dayjs from "dayjs";
import { Download, FileVideo, RotateCcw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { canvasGroupFor } from "@workbench/lib/canvas/canvas-pages";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { bindHostActions, type HostActionMap } from "@workbench/lib/canvas/host-actions";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { CanvasDialog } from "./canvas-dialog";
import { useDeviceProfile } from "./team-canvas";

type NamingRequest = HostActionMap["canvasNameVideos"][0] & {
    projectTitle: string;
    date: string;
    finish: (names: string[] | null) => void;
};

const invalid = /[<>:"/\\|?*\u0000-\u001f]/g;
function safePart(value: string) {
    return value.trim().replace(invalid, "_").replace(/[. ]+$/, "");
}

function checkNames(drafts: string[]) {
    const names = drafts.map((value) => value.trim().replace(/\.(mp4|webm|mov|m4v)$/i, "").trim());
    const seen = new Set<string>();
    const errors = names.map((name) => {
        if (!name) return "请输入文件名";
        if (name !== safePart(name)) return "文件名不能包含特殊路径符号或以句点结尾";
        if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) return "请换一个文件名，Windows 已保留此名称";
        const key = name.normalize().toLowerCase();
        if (seen.has(key)) return "与上方文件重名，请修改";
        seen.add(key);
        return "";
    });
    return { names, errors };
}

export function VideoDownloadDialog({ session }: { session: CanvasSession }) {
    const [request, setRequest] = useState<NamingRequest | null>(null);
    useLayoutEffect(() => {
        let pending: NamingRequest | null = null;
        const release = bindHostActions(session, {
            canvasNameVideos: (input, { signal }) => {
                signal.throwIfAborted();
                const project = canvasGroupFor(useCanvasStore.getState().projects, session.projectId);
                if (!project || pending) return null;
                return new Promise<string[] | null>((resolve) => {
                    const cancel = () => current.finish(null);
                    const current: NamingRequest = {
                        ...input, projectTitle: safePart(project.title) || "未命名画布", date: dayjs().format("YYYY.MM.DD"),
                        finish(names) {
                            if (pending !== current) return;
                            signal.removeEventListener("abort", cancel);
                            pending = null;
                            setRequest(null);
                            resolve(names);
                        },
                    };
                    pending = current;
                    signal.addEventListener("abort", cancel, { once: true });
                    setRequest(current);
                });
            },
        });
        return () => { release(); pending?.finish(null); };
    }, [session]);
    return request ? <VideoNames request={request} /> : null;
}

function VideoNames({ request }: { request: NamingRequest }) {
    const { projectTitle, videos, date, zipped, finish } = request;
    const label = safePart(useDeviceProfile()?.name ?? "") || "未备注";
    const defaults = videos.map((_, index) => date + "-" + projectTitle + (index + 1) + "-AI小组-" + label);
    const [edits, setEdits] = useState<Record<number, string>>({});
    const values = defaults.map((name, index) => edits[index] ?? name);
    const { names, errors } = checkNames(values);
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (!errors.some(Boolean)) finish(names);
    };
    const multiple = videos.length > 1;
    return <CanvasDialog open title={multiple ? "批量命名视频" : "下载视频"} width={multiple ? 640 : 540} onClose={() => finish(null)}>
        <form onSubmit={submit} className="flex flex-col gap-4 pt-1">
            <div className="flex items-center justify-between gap-3 text-xs">
                <span className="opacity-65">{multiple ? videos.length + " 个视频" : "文件名"}{zipped ? " · 确认后打包下载 ZIP" : ""}</span>
                <button type="button" className="flex items-center gap-1 opacity-70 hover:opacity-100 disabled:opacity-40"
                    onClick={() => setEdits({})} disabled={!Object.keys(edits).length}>
                    <RotateCcw className="size-3" />恢复默认
                </button>
            </div>
            <div className="-mx-1 flex max-h-[52vh] flex-col gap-4 overflow-y-auto overscroll-contain px-1 py-1" onWheel={(event) => event.stopPropagation()}>
                {videos.map(({ title, extension }, index) => (
                    <label className="grid shrink-0 gap-1.5" key={index}>
                        <span className="flex min-w-0 items-center gap-1.5 text-xs opacity-70">
                            <FileVideo aria-hidden className="size-3.5 shrink-0" />
                            {multiple && <span className="tabular-nums">{index + 1}.</span>}
                            <span title={title} className="truncate">{title}</span>
                        </span>
                        <span className="relative flex min-w-0 items-center">
                            <Input autoFocus={index === 0} aria-label={"视频 " + (index + 1) + " 文件名"} spellCheck={false} autoComplete="off"
                                value={values[index]} aria-invalid={!!errors[index]} className="h-10 min-w-0 pr-16 text-sm"
                                onChange={(event) => {
                                    const value = event.target.value;
                                    setEdits((previous) => ({ ...previous, [index]: value }));
                                }}
                                onBlur={() => {
                                    const value = values[index];
                                    if (value.toLowerCase().endsWith("." + extension)) setEdits((previous) => ({ ...previous, [index]: names[index] }));
                                }} />
                            <span className="pointer-events-none absolute right-3 text-xs opacity-60">.{extension}</span>
                        </span>
                        {errors[index] && <span role="alert" className="text-xs text-(--workbench-message-error)">{errors[index]}</span>}
                    </label>
                ))}
            </div>
            <footer className="flex items-center justify-end gap-2 border-t pt-4">
                <Button type="button" variant="ghost" onClick={() => finish(null)}>取消</Button>
                <Button type="submit" disabled={errors.some(Boolean)}><Download className="size-4" />{zipped ? "下载 ZIP" : "确认下载"}</Button>
            </footer>
        </form>
    </CanvasDialog>;
}
