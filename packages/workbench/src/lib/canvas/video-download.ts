import { saveAs } from "file-saver";

export type DownloadFolder = string | FileSystemDirectoryHandle;
type Picker = (options: { mode: "readwrite"; id: string }) => Promise<FileSystemDirectoryHandle>;
const picker = () => (window as Window & { showDirectoryPicker?: Picker }).showDirectoryPicker;

export function canChooseDownloadFolder() {
    return !!window.canvas75 || !!picker();
}

function desktop<T>(action: string, args: Record<string, unknown> = {}) {
    return window.canvas75!.studio<T>("storage-paths", { action, kind: "downloads", ...args });
}

export async function defaultDownloadFolder() {
    return (await desktop<{ downloads: string }>("list")).downloads;
}

export async function chooseDownloadFolder(): Promise<DownloadFolder | null> {
    if (window.canvas75) return desktop<string | null>("export-choose");
    const pick = picker();
    if (!pick) return null;
    try {
        return await pick.call(window, { mode: "readwrite", id: "canvas-videos" });
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return null;
        throw error;
    }
}

export async function writeDownload(folder: DownloadFolder | undefined, name: string, blob: Blob, signal: AbortSignal) {
    signal.throwIfAborted();
    if (typeof folder === "string") {
        // 逐块交给桌面进程，避免整批视频在内存中同时展开。
        const id = await desktop<string>("export-start", { folder, name });
        try {
            const chunk = 4 * 1024 * 1024;
            for (let start = 0; start < blob.size; start += chunk) {
                signal.throwIfAborted();
                const bytes = new Uint8Array(await blob.slice(start, start + chunk).arrayBuffer());
                signal.throwIfAborted();
                await desktop("export-write", { id, bytes });
            }
            signal.throwIfAborted();
            await desktop("export-done", { id });
        } catch (error) {
            await desktop("export-cancel", { id }).catch(() => {});
            throw error;
        }
        return;
    }
    if (!folder) {
        if (window.canvas75) throw Error("请选择下载文件夹。");
        saveAs(blob, name);
        return;
    }
    const dot = name.lastIndexOf(".");
    let fileName = name;
    for (let n = 1; ; n++) {
        signal.throwIfAborted();
        try {
            await folder.getFileHandle(fileName);
        } catch (error) {
            if (error instanceof DOMException && error.name === "NotFoundError") break;
            throw error;
        }
        fileName = name.slice(0, dot) + " (" + n + ")" + name.slice(dot);
    }
    signal.throwIfAborted();
    const file = await folder.getFileHandle(fileName, { create: true });
    const stream = await file.createWritable();
    await blob.stream().pipeTo(stream, { signal });
}
