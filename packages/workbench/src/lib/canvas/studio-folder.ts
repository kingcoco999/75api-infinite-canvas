import { normalizeMediaFile } from "../media-source";

export type FolderPicture = { file: File; path: string; name: string; id: string };
export type FolderScript = { path: string; text: string; selected: boolean };
export type StudioFolder = { name: string; images: FolderPicture[]; scripts: FolderScript[]; warnings: string[]; skipped: number };

function decodeText(bytes: Uint8Array) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { return new TextDecoder("gb18030").decode(bytes); }
}

export async function scanStudioFolder(files: File[], signal: AbortSignal): Promise<StudioFolder> {
    const name = files[0]?.webkitRelativePath.split("/")[0] || "本机文件夹";
    const folder: StudioFolder = { name, images: [], scripts: [], warnings: [], skipped: 0 };
    const compare = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
    const names = new Map<string, number>();
    for (const file of files.sort((a,b) => compare.compare(a.webkitRelativePath,b.webkitRelativePath))) {
        signal.throwIfAborted();
        const path = file.webkitRelativePath.split("/").slice(1).join("/") || file.name;
        if (path.split("/").some(s => s.startsWith(".") || s.startsWith("~$"))) { folder.skipped++; continue; }
        if (/\.(md|markdown|txt|docx?)$/i.test(file.name)) {
            try {
                const bytes = new Uint8Array(await file.arrayBuffer());
                const text = (/\.docx?$/i.test(file.name) ? (await import("./studio-word")).readWord(bytes) : decodeText(bytes))
                    .replace(/\r\n?/g, "\n").trim();
                if (!text) throw Error("没有可读取的正文");
                folder.scripts.push({ path, text, selected: true });
            } catch (e) {
                folder.warnings.push(path + " · " + (e instanceof Error ? e.message : "读取失败"));
            }
        } else if (/\.(png|jpe?g|jfif|webp|gif|bmp|avif|svg|tiff?|heic)$/i.test(file.name)) {
            const image = normalizeMediaFile(file);
            if (!image.size) { folder.warnings.push(path + " · 空图片"); continue; }
            const key = file.name.normalize("NFC").toLowerCase();
            names.set(key, (names.get(key) || 0) + 1);
            folder.images.push({ file: image, path, name: file.name, id: JSON.stringify([file.webkitRelativePath || path, file.size, file.lastModified]) });
        } else folder.skipped++;
    }
    signal.throwIfAborted();
    for (const image of folder.images) {
        if (names.get(image.name.normalize("NFC").toLowerCase())! > 1) image.name = image.path;
    }
    return folder;
}
