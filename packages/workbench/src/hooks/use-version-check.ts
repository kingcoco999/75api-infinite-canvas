import { useCallback, useEffect, useRef, useState } from "react";
import defaults from "../../../../UPDATE_SOURCE.json";
import { APP_VERSION } from "@workbench/constant/env";
import { fetchUpdate, parseUpdateSource, UPDATE_INTERVAL, type UpdateSource } from "@workbench/lib/version-update";

const sourceKey = "canvas.update.source";
const historyKey = "canvas.update.history";
const localReleases = __APP_RELEASES__ || [];
export const defaultSource = parseUpdateSource(defaults.repository, defaults.branch);

function readPreference(key: string) {
    try { return JSON.parse(localStorage.getItem(key) || "null"); }
    catch { return null; }
}

function initialSource() {
    if (import.meta.env.VITE_CANVAS75_DESKTOP === "1") return { repository: defaults.repository, branch: "releases" };
    const stored = readPreference(sourceKey);
    return parseUpdateSource(stored?.repository, stored?.branch) ?? defaultSource;
}

function readHistory(source: UpdateSource | null) {
    const key = source ? `${source.repository}#${source.branch}` : "";
    const previous = readPreference(historyKey);
    const saved = previous?.key === key ? previous : null;
    return {
        key,
        checkedAt: Number(saved?.checkedAt) || 0,
        syncedAt: Number(saved?.syncedAt) || 0,
        notified: typeof saved?.notified === "string" ? saved.notified : "",
    };
}

export function useVersionCheck() {
    const [source, setSource] = useState(initialSource);
    const [open, setOpen] = useState(false);
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState("");
    const [result, setResult] = useState<Awaited<ReturnType<typeof fetchUpdate>> | null>(null);
    const [history, setHistory] = useState(() => readHistory(source));
    const active = useRef<AbortController | null>(null);
    const recent = useRef(history);

    const checkLatestRelease = useCallback(async (manual = true) => {
        if (!source) { if (manual) setOpen(true); return; }
        if (active.current) return;
        const controller = new AbortController();
        active.current = controller;
        const { signal } = controller;
        const next = { ...recent.current };
        setChecking(true);
        try {
            const update = await fetchUpdate(source, APP_VERSION, signal);
            signal.throwIfAborted();
            setResult(update);
            setError("");
            if (!update.behind && !update.ahead) next.syncedAt = Date.now();
            const notice = `${APP_VERSION}->${update.latestVersion}`;
            if (manual && update.behind > 0 && import.meta.env.VITE_CANVAS75_DESKTOP === "1") setOpen(true);
            if (update.behind >= 2) {
                if (manual || (next.notified !== notice && readHistory(source).notified !== notice)) setOpen(true);
                next.notified = notice;
            }
        } catch (cause) {
            if (controller.signal.aborted) return;
            setError(cause instanceof Error && /^(无法读取|VERSION)/.test(cause.message)
                ? cause.message : import.meta.env.VITE_CANVAS75_DESKTOP === "1" ? "无法连接 GitHub 或验证桌面更新签名，请稍后重试。" : "无法连接 GitHub，请检查网络后重试。");
            if (manual && import.meta.env.VITE_CANVAS75_DESKTOP === "1") setOpen(true);
        } finally {
            if (active.current === controller) {
                active.current = null;
                setChecking(false);
                next.checkedAt = Date.now();
                recent.current = next;
                setHistory(next);
                try { localStorage.setItem(historyKey, JSON.stringify(next)); }
                catch { /* 禁用本地存储时仍保留本次会话的提醒状态。 */ }
            }
        }
    }, [source]);

    useEffect(() => {
        if (!source) return;
        const check = () => void checkLatestRelease(false);
        const resume = () => {
            if (document.visibilityState === "visible" && Date.now() - recent.current.checkedAt >= UPDATE_INTERVAL) check();
        };
        check();
        const timer = window.setInterval(check, UPDATE_INTERVAL);
        document.addEventListener("visibilitychange", resume);
        window.addEventListener("online", check);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", resume);
            window.removeEventListener("online", check);
            active.current?.abort();
            active.current = null;
        };
    }, [source, checkLatestRelease]);

    const saveSource = (override: UpdateSource | null) => {
        const next = override ?? defaultSource;
        try {
            if (override) localStorage.setItem(sourceKey, JSON.stringify(override));
            else localStorage.removeItem(sourceKey);
        } catch { return false; }
        if (source?.repository === next?.repository && source?.branch === next?.branch) {
            if (source) void checkLatestRelease();
            return true;
        }
        active.current?.abort();
        active.current = null;
        setChecking(false);
        setResult(null);
        setError("");
        recent.current = readHistory(next);
        setHistory(recent.current);
        setSource(next);
        return true;
    };

    const behind = result?.behind ?? 0;
    const status = !source ? "设置更新源" : checking ? "检查中" : error ? "检查失败" : !result ? "待检查"
        : behind ? `落后 ${behind} 个版本` : result.ahead ? "本地领先" : "已同步";
    const tone = !source || error || !result ? "neutral" : behind >= 2 ? "red" : behind === 1 ? "yellow" : result.ahead ? "neutral" : "green";
    return {
        source, saveSource, open, setOpen, checking, checkLatestRelease, status, tone, error, behind,
        latestVersion: result?.latestVersion, releases: result?.releases?.length ? result.releases : localReleases,
        checkedAt: history.checkedAt, syncedAt: history.syncedAt,
    };
}
