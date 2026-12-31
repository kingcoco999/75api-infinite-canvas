import { useEffect, useLayoutEffect, useState, type FormEvent } from "react";
import dayjs from "dayjs";
import { Download, FileVideo, Folder, FolderOpen, LoaderCircle, RotateCcw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { canvasGroupFor } from "@workbench/lib/canvas/canvas-pages";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { bindHostActions, type HostActionMap } from "@workbench/lib/canvas/host-actions";
import { canChooseDownloadFolder, chooseDownloadFolder, defaultDownloadFolder, type DownloadFolder } from "@workbench/lib/canvas/video-download";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { CanvasDialog } from "./canvas-dialog";
import { useDeviceProfile } from "./team-canvas";

type NamingRequest = HostActionMap["canvasNameVideos"][0] & {
    projectTitle: string;
    date: string;
    finish: (saved: boolean) => void;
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
                if (!project || pending) return false;
                return new Promise<boolean>((resolve) => {
                    const cancel = () => current.finish(false);
                    const current: NamingRequest = {
                        ...input, projectTitle: safePart(project.title) || "未命名画布", date: dayjs().format("YYYY.MM.DD"),
                        finish(saved) {
                            if (pending !== current) return;
                            signal.removeEventListener("abort", cancel);
                            pending = null;
                            setRequest(null);
                            resolve(saved);
                        },
                    };
                    pending = current;
                    signal.addEventListener("abort", cancel, { once: true });
                    setRequest(current);
                });
            },
        });
        return () => { release(); pending?.finish(false); };
    }, [session]);
    return request ? <VideoNames request={request} /> : null;
}

function VideoNames({ request }: { request: NamingRequest }) {
    const { projectTitle, videos, date, total, finish } = request;
    const label = safePart(useDeviceProfile()?.name ?? "") || "未备注";
    const defaults = videos.map((_, index) => date + "-" + projectTitle + (index + 1) + "-AI小组-" + label);
    const [edits, setEdits] = useState<Record<number, string>>({});
    const values = defaults.map((name, index) => edits[index] ?? name);
    const { names, errors } = checkNames(values);
    const [folder, setFolder] = useState<DownloadFolder>();
    const [status, setStatus] = useState<"loading" | "choosing" | "saving" | "idle">(window.canvas75 ? "loading" : "idle");
    const [completed, setCompleted] = useState(0);
    const [error, setError] = useState("");
    const busy = status !== "idle";
    const folderName = typeof folder === "string" ? folder : folder?.name;
    useEffect(() => {
        if (!window.canvas75) return;
        let active = true;
        void defaultDownloadFolder().then((path) => { if (active) setFolder(path); })
            .catch(() => { if (active) setError("无法读取默认下载目录，请选择文件夹。"); })
            .finally(() => { if (active) setStatus("idle"); });
        return () => { active = false; };
    }, []);
    const choose = async () => {
        if (busy) return;
        setStatus("choosing");
        try {
            const selected = await chooseDownloadFolder();
            if (selected) { setFolder(selected); setError(""); }
        } catch { setError("无法使用这个文件夹，请选择有写入权限的目录。"); }
        finally { setStatus("idle"); }
    };
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (busy || errors.some(Boolean) || (window.canvas75 && !folder)) return;
        setStatus("saving");
        setError("");
        try {
            await request.save(names, folder, setCompleted);
            finish(true);
        } catch {
            setStatus("idle");
            setError("保存失败，请检查素材、文件名和目录权限。重试会从未保存的文件继续。");
        }
    };
    const multiple = videos.length > 1;
    return <CanvasDialog open title={multiple ? "批量命名视频" : "下载视频"} width={multiple ? 640 : 540} onClose={() => { if (status !== "saving") finish(false); }}>
        <form onSubmit={submit} className="flex flex-col gap-4 pt-1">
            <div className="flex items-center justify-between gap-3 text-xs">
                <span className="opacity-65">{multiple ? videos.length + " 个视频" : "文件名"}{total > videos.length ? " · 另有 " + (total - videos.length) + " 个文件" : ""}{total > 1 ? " · 逐个保存" : ""}</span>
                <button type="button" className="flex items-center gap-1 opacity-70 hover:opacity-100 disabled:opacity-40"
                    onClick={() => setEdits(Object.fromEntries(values.slice(0, completed).map((name, i) => [i, name])))}
                    disabled={busy || !values.some((name, i) => i >= completed && name !== defaults[i])}>
                    <RotateCcw className="size-3" />恢复默认
                </button>
            </div>
            <div className="-mx-1 flex max-h-[46vh] flex-col gap-4 overflow-y-auto overscroll-contain px-1 py-1" onWheel={(event) => event.stopPropagation()}>
                {videos.map(({ title, extension }, index) => (
                    <label className="grid shrink-0 gap-1.5" key={index}>
                        <span className="flex min-w-0 items-center gap-1.5 text-xs opacity-70">
                            <FileVideo aria-hidden className="size-3.5 shrink-0" />
                            {multiple && <span className="tabular-nums">{index + 1}.</span>}
                            <span title={title} className="truncate">{title}</span>
                        </span>
                        <span className="relative flex min-w-0 items-center">
                            <Input autoFocus={index === 0} aria-label={"视频 " + (index + 1) + " 文件名"} spellCheck={false} autoComplete="off"
                                disabled={status === "saving" || index < completed}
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
            <div className="flex min-w-0 items-center gap-3 border-t pt-4">
                <Folder aria-hidden className="size-4 shrink-0 opacity-65" />
                <div className="min-w-0 flex-1">
                    <div className="text-xs opacity-60">{completed ? "剩余文件保存到" : "保存到"}</div>
                    <div dir="auto" className="mt-1 truncate select-text text-sm" title={folderName}>
                        {folderName || (status === "loading" ? "正在读取目录…" : window.canvas75 ? "请选择文件夹" : "浏览器默认下载目录")}
                    </div>
                </div>
                {canChooseDownloadFolder() && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void choose()}>
                    <FolderOpen className="size-4" />选择文件夹
                </Button>}
            </div>
            {error && <div role="alert" className="text-xs text-(--workbench-message-error)">{error}</div>}
            <footer className="flex items-center justify-end gap-2">
                <span className="mr-auto text-xs opacity-65" role="status">{status === "saving" || completed ? "已保存 " + completed + " / " + total : "同名文件会自动添加序号"}</span>
                <Button type="button" variant="ghost" disabled={status === "saving"} onClick={() => finish(false)}>取消</Button>
                <Button type="submit" disabled={busy || errors.some(Boolean) || (!!window.canvas75 && !folder)}>
                    {status === "saving" ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />}
                    {status === "saving" ? "保存中…" : completed ? "继续保存" : total > 1 ? "全部下载" : "确认下载"}
                </Button>
            </footer>
        </form>
    </CanvasDialog>;
}
