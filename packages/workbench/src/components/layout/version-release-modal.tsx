import { useCallback, useRef, useState, type CSSProperties } from "react";
import { Dialog } from "radix-ui";
import { Download, X } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@infinite-canvas/plugin-sdk/ui/tooltip";

import { defaultSource, useVersionCheck } from "@workbench/hooks/use-version-check";
import { parseUpdateSource, updateUrls, type UpdateSource } from "@workbench/lib/version-update";
import { APP_VERSION } from "@workbench/constant/env";
import "./version-release-modal.css";

function getTagColor(type: string) {
    if (type === "新增" || type === "Added") return "green";
    if (type === "修复" || type === "Fixed") return "red";
    if (type === "调整" || type === "Changed") return "blue";
    if (type === "文档" || type === "Docs") return "purple";
    return "default";
}

function formatTime(value: number) {
    if (!value) return "—";
    const date = new Date(value);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function UpdateSourceSettings({ source, saveSource }: Pick<ReturnType<typeof useVersionCheck>, "source" | "saveSource">) {
    const [editing, setEditing] = useState(!source);
    const [message, setMessage] = useState("");
    const save = (value: UpdateSource | null) => {
        if (!saveSource(value)) {
            setMessage("无法保存，请允许浏览器使用本地存储。");
            return;
        }
        setMessage("");
        setEditing(false);
    };
    if (source && !editing) return (
        <div className="mb-3 flex min-w-0 items-center gap-2 text-xs">
            <span className="shrink-0 opacity-60">更新源</span>
            <a className="min-w-0 truncate hover:underline" href={updateUrls(source).page} target="_blank" rel="noopener noreferrer">
                {source.repository} · {source.branch}
            </a>
            <Button asChild variant="ghost" size="sm" className="ml-auto shrink-0">
                <a href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(source, null, 4))}`} download="UPDATE_SOURCE.json">
                    <Download />导出更新源
                </a>
            </Button>
            <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={() => setEditing(true)}>更换仓库</Button>
        </div>
    );
    return (
        <form className="mb-4 space-y-2 rounded-xl border p-3" onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const next = parseUpdateSource(String(data.get("repository")), String(data.get("branch")));
            if (!next) { setMessage("请填写有效的 GitHub 仓库和分支，例如 owner/repo 和 main。"); return; }
            save(next);
        }}>
            <div className="flex gap-2">
                <label className="min-w-0 flex-1 space-y-1 text-xs font-medium">GitHub 公开仓库
                    <Input name="repository" defaultValue={source?.repository} placeholder="https://github.com/用户名/仓库名" autoComplete="off" required />
                </label>
                <label className="w-1/4 space-y-1 text-xs font-medium">分支
                    <Input name="branch" defaultValue={source?.branch ?? "main"} placeholder="main" autoComplete="off" />
                </label>
            </div>
            <p className="text-xs leading-5 opacity-70">本机每 5 分钟检查仓库根目录的 VERSION 和 CHANGELOG.md。请勿填写密钥。要分发给其他电脑，保存后导出更新源，把文件放入源码根目录。</p>
            {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
            <div className="flex flex-wrap justify-end gap-1">
                {source && <Button variant="ghost" size="sm" type="button" className="mr-auto" onClick={() => save(null)}>{defaultSource ? "恢复默认" : "清除更新源"}</Button>}
                {source && <Button variant="ghost" size="sm" type="button" onClick={() => { setEditing(false); setMessage(""); }}>取消</Button>}
                <Button type="submit" size="sm">保存并检查</Button>
            </div>
        </form>
    );
}

type VersionReleaseModalProps = {
    className?: string;
    style?: CSSProperties;
};

export function VersionReleaseModal({ className, style }: VersionReleaseModalProps) {
    const { open, setOpen, source, saveSource, latestVersion, releases, checking, checkLatestRelease,
        status, tone, error, behind, checkedAt, syncedAt } = useVersionCheck();
    const times = <span className="version-times">
        <span>上次同步 <time>{formatTime(syncedAt)}</time></span>
        <span>上次检查 <time>{formatTime(checkedAt)}</time></span>
    </span>;
    const trigger = useRef<HTMLButtonElement>(null);
    const scrollTop = useRef(0);
    const restoreScroll = useCallback((element: HTMLDivElement | null) => {
        if (element) element.scrollTop = scrollTop.current;
    }, []);

    return (
        <Dialog.Root open={open} onOpenChange={setOpen}>
            <Dialog.Trigger asChild>
                <button ref={trigger} type="button" title="查看版本更新" style={style}
                    className={className || "shrink-0 cursor-pointer text-xs font-medium text-stone-500 transition hover:text-stone-950 dark:text-stone-400 dark:hover:text-white"}>
                    {APP_VERSION}
                </button>
            </Dialog.Trigger>
            <TooltipProvider delayDuration={250}>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <button type="button" data-tone={tone} style={style} disabled={checking} aria-busy={checking}
                            className="version-indicator" onClick={() => void checkLatestRelease()}
                            aria-label={source ? `检查更新，${status}` : "设置 GitHub 更新源"}>
                            <span className="version-light" aria-hidden />
                            <span className="version-state" aria-live="polite">{status}</span>
                            {source && times}
                        </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" sideOffset={6} className="flex-col items-start gap-1 text-xs">
                        <span>{error || (source ? `${status}${latestVersion ? " · 最新 " + latestVersion : ""}` : "点击设置 GitHub 更新源")}</span>
                        {source && times}
                        {source && <span>点击灯检查更新，点击版本号查看详情</span>}
                    </TooltipContent>
                </Tooltip>
            </TooltipProvider>
            <Dialog.Portal>
                <Dialog.Overlay className="fixed inset-0 z-[1000] bg-black/45 duration-200 ease-out motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0" />
                <Dialog.Content aria-describedby={undefined}
                    onOpenAutoFocus={(event) => {
                        if (trigger.current?.matches(":focus-visible") && event.currentTarget instanceof HTMLElement) {
                            event.preventDefault();
                            event.currentTarget.focus({ preventScroll: true });
                        }
                    }}
                    className="workbench-dialog fixed left-1/2 top-1/2 z-[1000] flex max-h-[calc(100dvh_-_16px)] w-[calc(100%_-_16px)] max-w-[680px] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[8px] bg-(--workbench-elevated-panel) px-6 py-5 text-(--workbench-elevated-text) outline-none duration-200 ease-out motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=open]:zoom-in-95 motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=closed]:zoom-out-95 focus-visible:outline-3 focus-visible:outline-offset-1 focus-visible:outline-primary">
                    <Dialog.Close aria-label="关闭" className="absolute right-3 top-3 grid size-8 cursor-pointer place-items-center rounded text-current/50 transition hover:bg-muted hover:text-current">
                        <X aria-hidden className="size-5" />
                    </Dialog.Close>
                    <Dialog.Title className="mb-3 shrink-0 text-base font-semibold leading-6">{behind && !error ? `有 ${behind} 个新版本可更新` : "版本更新"}</Dialog.Title>
                    <div className="mb-3 grid shrink-0 grid-cols-2 gap-3">
                        <div className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
                            <div className="text-xs text-stone-500 dark:text-stone-400">当前版本</div>
                            <div className="mt-1 text-base font-semibold text-stone-950 dark:text-stone-100">{APP_VERSION}</div>
                        </div>
                        <div className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
                            <div className="flex items-center justify-between gap-3">
                                <div className="text-xs text-stone-500 dark:text-stone-400">最新版本</div>
                                <button type="button" disabled={!source || checking} onClick={() => void checkLatestRelease()}
                                    className="cursor-pointer bg-transparent p-0 text-[11px] font-normal text-stone-400 underline-offset-2 transition hover:text-stone-700 hover:underline dark:text-stone-500 dark:hover:text-stone-300">
                                    {checking ? "检查中..." : "检查更新"}
                                </button>
                            </div>
                            <div className="mt-1 text-base font-semibold text-stone-950 dark:text-stone-100">{error ? "检查失败" : latestVersion ?? "—"}</div>
                        </div>
                    </div>
                    <UpdateSourceSettings source={source} saveSource={saveSource} />
                    {error && <p role="alert" className="mb-3 text-xs text-destructive">{error}</p>}
                    {source && !error && behind > 0 && (
                        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted p-3">
                            <p className="min-w-40 flex-1 text-xs leading-5">请先保存作品，等待生成任务结束后再更新。下载不会覆盖本机文件。</p>
                            <Button asChild size="sm">
                                <a href={updateUrls(source).archive} target="_blank" rel="noopener noreferrer"><Download />下载新版源码</a>
                            </Button>
                        </div>
                    )}
                    <div ref={restoreScroll} role="region" aria-label="版本记录" tabIndex={0} onScroll={(event) => { scrollTop.current = event.currentTarget.scrollTop; }} className="min-h-0 max-h-[48vh] overflow-y-auto pr-2">
                        <ol className="release-timeline">
                            {/* 远程与本地版本列表切换时，保留正在阅读的时间线行作为滚动锚点。 */}
                            {releases.map((release, index) => (
                                <li key={index}>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-sm font-semibold text-stone-950 dark:text-stone-100">{release.version === "Unreleased" ? "未发布" : release.version}</span>
                                        <span className="text-xs text-stone-500 dark:text-stone-400">{release.date}</span>
                                        <div className="flex min-w-0 items-center gap-1.5">
                                            {release.version === latestVersion ? <span className="release-tag" data-tone="green">最新</span> : null}
                                            {release.version === APP_VERSION ? <span className="release-tag">当前</span> : null}
                                        </div>
                                    </div>
                                    <div className="mt-2 space-y-1.5">
                                        {release.items.map((item, index) => (
                                            <div key={`${release.version}-${index}`} className="flex items-start gap-2 text-sm leading-6 text-stone-700 dark:text-stone-300">
                                                <span className="release-tag" data-tone={getTagColor(item.type)}>{item.type}</span>
                                                <span className="min-w-0 flex-1">{item.content}</span>
                                            </div>
                                        ))}
                                    </div>
                                </li>
                            ))}
                        </ol>
                    </div>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
