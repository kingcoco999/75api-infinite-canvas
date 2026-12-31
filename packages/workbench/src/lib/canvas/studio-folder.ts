import { normalizeMediaFile } from "../media-source";

export type FolderPicture = { file: File; path: string; name: string; id: string };
export type FolderScript = { path: string; text: string; selected: boolean };
export type StudioFolder = { name: string; template: boolean; images: FolderPicture[]; scripts: FolderScript[]; warnings: string[]; skipped: number };

const relativePath = (file: File) => file.webkitRelativePath.split("/").slice(1).join("/") || file.name;
const ignored = (path: string) => path.split("/").some(s => s.startsWith(".") || s.startsWith("~$"));
const masterName = /^完整视频生成提示词剧本\.(?:txt|md|markdown|docx?)$/i;

function decodeText(bytes: Uint8Array) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { return new TextDecoder("gb18030").decode(bytes); }
}

export async function scanStudioFolder(files: File[], signal: AbortSignal): Promise<StudioFolder> {
    const name = files[0]?.webkitRelativePath.split("/")[0] || "本机文件夹";
    // Decide which script owns the package before reading any document bodies.
    const masters = files.filter(file => masterName.test(file.name.trim()) && !ignored(relativePath(file)));
    const root = masters.filter(file => !relativePath(file).includes("/"));
    const candidates = root.length ? root : masters;
    const template = masters.length > 0 || name.endsWith("制作包") ||
        files.some(file => /(^|\/)分段提示词\/|(^|\/)生图提示词\.txt$/i.test(relativePath(file)));
    const folder: StudioFolder = { name, template, images: [], scripts: [], warnings: [], skipped: 0 };
    const master = candidates.length === 1 ? candidates[0] : undefined;
    if (template && !master) folder.warnings.push(candidates.length
        ? "存在多份同名主剧本，请在制作包根目录只保留一份「完整视频生成提示词剧本」。"
        : "没有找到「完整视频生成提示词剧本」，本次只导入图片。");
    const compare = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
    const names = new Map<string, number>();
    for (const file of files.sort((a,b) => compare.compare(a.webkitRelativePath,b.webkitRelativePath))) {
        signal.throwIfAborted();
        const path = relativePath(file);
        if (ignored(path)) { folder.skipped++; continue; }
        if (/\.(md|markdown|txt|docx?)$/i.test(file.name)) {
            if (template && file !== master) { folder.skipped++; continue; }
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
