import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Archive, CircleAlert, Download, FolderOpen, HardDrive, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { errorText, studio } from "@workbench/lib/canvas/studio";

type Kind = "downloads" | "cache" | "workspace";
type DirectoryState = Record<Kind, string> & {
    customDownloads: boolean;
    customCache: boolean;
    nextCache?: string;
    pending?: string;
};
type PathAction = "list" | "open" | "choose" | "cancel" | "reset";

const rows = [
    { kind: "downloads", icon: Download, title: "文件下载", help: "用于新下载的图片、视频和导出文件，更改后立即生效。" },
    { kind: "cache", icon: HardDrive, title: "缓存位置", help: "下次启动时切换缓存目录。登录信息仍保存在本机。" },
    { kind: "workspace", icon: Archive, title: "工作区与素材", help: "下次启动时复制画布、素材和历史备份。校验通过后切换，原文件保留。" },
] as const;

export function DesktopPaths() {
    const [paths, setPaths] = useState<DirectoryState>();
    const [busy, setBusy] = useState<Kind | "list" | null>("list");
    const [error, setError] = useState("");
    const run = useCallback(async (action: PathAction, kind?: Kind) => {
        setBusy(kind ?? "list");
        setError("");
        try {
            setPaths(await studio<DirectoryState>("storage-paths", { action, kind }));
        } catch (reason) {
            setError(errorText(reason));
        } finally {
            setBusy(null);
        }
    }, []);

    useEffect(() => { void run("list"); }, [run]);

    return (
        <section className="rounded-xl border border-(--storage-line) px-5 py-1 sm:px-6" aria-label="桌面版文件位置" aria-busy={!!busy}>
            <div className="flex items-center justify-between gap-3 py-4">
                <h3 className="m-0 text-sm font-semibold">文件位置</h3>
                {busy && <LoaderCircle aria-label="正在读取目录" className="size-4 animate-spin" />}
            </div>
            {error && (
                <div role="alert" className="storage-usage-error mb-4 flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
                    <CircleAlert aria-hidden className="size-4 shrink-0" />{error}
                    {!paths && <Button type="button" variant="ghost" disabled={!!busy} onClick={() => void run("list")}>重试</Button>}
                </div>
            )}
            {paths && rows.map(({ kind, title, icon: Icon, help }) => {
                const next = kind === "cache" ? paths.nextCache : kind === "workspace" ? paths.pending : undefined;
                const custom = kind === "downloads" ? paths.customDownloads : kind === "cache" && paths.customCache;
                return (
                    <div key={kind} className="border-t border-(--storage-line) py-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-sm font-medium"><Icon aria-hidden className="size-4" />{title}</div>
                            <div className="flex flex-wrap items-center gap-1">
                                <Button type="button" variant="ghost" aria-label={"打开" + title + "目录"} disabled={!!busy} onClick={() => void run("open", kind)}>
                                    <FolderOpen aria-hidden className="size-3.5" />打开
                                </Button>
                                {custom && !next && <Button type="button" variant="ghost" disabled={!!busy} onClick={() => void run("reset", kind)}>恢复默认</Button>}
                                {next ? (
                                    <Button type="button" variant="outline" disabled={!!busy} onClick={() => void run("cancel", kind)}>
                                        {kind === "workspace" ? "取消迁移" : "取消更改"}
                                    </Button>
                                ) : (
                                    <Button type="button" variant="outline" disabled={!!busy} onClick={() => void run("choose", kind)}>
                                        {kind === "workspace" ? "迁移工作区" : "选择目录"}
                                    </Button>
                                )}
                            </div>
                        </div>
                        <div className="mt-2 select-text rounded-md bg-(--storage-hover) px-3 py-2 text-xs leading-5 break-all">{paths[kind]}</div>
                        {next && <div role="status" className="mt-2 select-text text-xs leading-5 break-all">下次启动将{kind === "workspace" ? "迁移到" : "切换到"} {next}</div>}
                        <p className="mt-2 mb-0 text-xs leading-5 text-(--storage-secondary)">{help}</p>
                    </div>
                );
            })}
        </section>
    );
}
