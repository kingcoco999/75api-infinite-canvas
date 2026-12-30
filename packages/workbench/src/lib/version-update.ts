import { parse } from "semver";
import { parseChangelog } from "./release";
import { network } from "@workbench/services/network/runtime";

export type UpdateSource = { repository: string; branch: string };
export type DownloadProgress = { bytes: number; total: number } | { backup: true };
declare global {
    interface Window {
        canvas75?: {
            ready(): Promise<boolean>;
            studio<T = unknown>(action: string, value?: unknown): Promise<T>;
            onChange(listener: (topic: "tasks" | "profile") => void): () => void;
            check(): Promise<{ version: string; notes: string } | null>;
            install(version: string, progress: (value: DownloadProgress) => void): Promise<string>;
            cancelDownload(): void;
            settings(): Promise<void>;
        };
    }
}
export const UPDATE_INTERVAL = 5 * 60 * 1000;

export function parseUpdateSource(repository: string, branch = "main"): UpdateSource | null {
    if (typeof repository !== "string" || typeof branch !== "string") return null;
    const path = repository.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "").replace(/\.git$/i, "");
    const ref = branch.trim() || "main";
    // 仅接受 GitHub 仓库路径，拒绝凭据、查询串、相对路径和任意远端 URL。
    if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+$/i.test(path) || /\/\.{1,2}$/.test(path)) return null;
    if (!/^[a-z0-9_][a-z0-9_./-]*$/i.test(ref) || ref.includes("..") || ref.split("/").some(part => !part || part.startsWith(".") || part.endsWith("."))) return null;
    return { repository: path, branch: ref };
}

export function updateUrls({ repository, branch }: UpdateSource) {
    const base = `https://github.com/${repository}`;
    return {
        raw: `https://raw.githubusercontent.com/${repository}/${branch}`,
        page: `${base}/tree/${branch}`,
        archive: `${base}/archive/refs/heads/${branch}.zip`,
    };
}

// 优先按真实发布记录计数。跨主次版本不能直接拿版本号相减。
export function compareVersions(current: string, remote: string, changelog: string) {
    const local = parse(current.trim());
    const latest = parse(remote.trim());
    if (!local || !latest || latest.prerelease.length) throw new Error("VERSION 应填写正式版本号，例如 v1.1.2。");
    const comparison = latest.compare(local);
    const versions = new Set<string>();
    for (const heading of changelog.matchAll(/^##[ \t]+\[?(v?\d+\.\d+\.\d+)\]?(?=\s|$)/gim)) {
        const version = parse(heading[1]);
        if (version && version.compare(local) > 0 && version.compare(latest) <= 0) versions.add(version.version);
    }
    let behind = 0;
    if (comparison > 0) {
        const hasLatestEntry = versions.has(latest.version);
        versions.add(latest.version);
        behind = versions.size;
        // 只上传 VERSION、尚未写入发布记录时，同一小版本内按补丁号估算。
        if (!hasLatestEntry && local.major === latest.major && local.minor === latest.minor) {
            behind = Math.max(behind, latest.patch - local.patch);
        }
    }
    return { latestVersion: `v${latest.version}`, behind, ahead: comparison < 0 };
}

export async function fetchUpdate(source: UpdateSource, current: string, signal: AbortSignal) {
    if (import.meta.env.VITE_CANVAS75_DESKTOP === "1") {
        const latest = await window.canvas75?.check();
        signal.throwIfAborted();
        if (!latest) throw new Error("无法读取 GitHub 桌面更新清单，请确认已发布正式版及 release.json。");
        return { ...compareVersions(current, latest.version, latest.notes), releases: parseChangelog(latest.notes) };
    }
    const { raw } = updateUrls(source);
    const stamp = Date.now();
    const privateRepo = source.repository.toLowerCase() === "kingcoco999/75api-infinite-canvas" && source.branch === "main";
    const read = async (file: string) => {
        if (privateRepo) {
            const response = await fetch("/__canvas75/updates/" + file, {
                signal, cache: "no-store", credentials: "omit", headers: { "x-canvas75-check": "1" },
            });
            if (!response.ok || !response.headers.get("content-type")?.startsWith("text/plain")) {
                throw new Error("私有仓库检查失败。请重启开发版，确认本机 GitHub CLI 已登录且有仓库读取权限。");
            }
            return response.text();
        }
        const response = await fetch(network.url(`${raw}/${file}?check=${stamp}`), {
            signal, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
        });
        if (!response.ok) throw new Error(`无法读取 ${file}，请检查公开仓库地址和分支。`);
        return response.text();
    };
    const remote = await read("VERSION");
    const compared = compareVersions(current, remote, "");
    if (!compared.behind) return { ...compared, releases: null };
    const log = await read("CHANGELOG.md").catch(() => "");
    signal.throwIfAborted();
    return { ...compareVersions(current, remote, log), releases: log ? parseChangelog(log) : null };
}
