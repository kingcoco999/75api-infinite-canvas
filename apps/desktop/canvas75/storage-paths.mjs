import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { basename, dirname, join, normalize, parse, resolve, sep } from "node:path";
import { accessSync, constants, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync,
    readdirSync, readlinkSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, open, readdir, readFile, rename, statfs, unlink, utimes } from "node:fs/promises";

const same = (left, right) => resolve(left).toLowerCase() === resolve(right).toLowerCase();
const inside = (file, root) => same(file, root) || resolve(file).toLowerCase().startsWith(resolve(root).toLowerCase() + sep);
const info = file => lstatSync(file, { throwIfNoEntry: false });
const cacheNames = ["Cache", "Code Cache", "GPUCache", "GPUPersistentCache", "GrShaderCache", "ShaderCache", "DawnGraphiteCache", "DawnWebGPUCache"];
const cacheMarker = ".canvas75-cache";

function checkCachePath(folder) {
    const entry = info(folder);
    if (!entry) return;
    if (!entry.isDirectory() || entry.isSymbolicLink() || !same(realpathSync(folder), folder)) throw Error("INVALID_LOCATION");
    if (!readdirSync(folder).length) return;
    const marker = join(folder, cacheMarker);
    if (!info(marker)?.isFile() || readFileSync(marker, "utf8") !== "Canvas75") throw Error("CACHE_OCCUPIED");
}

function writable(folder) {
    accessSync(folder, constants.W_OK);
    const check = join(folder, ".canvas75-write-" + randomUUID());
    writeFileSync(check, "", { flag: "wx" });
    unlinkSync(check);
}

// Redirect only expendable cache folders, never cookies, IndexedDB, local storage or credentials.
// Replace only junctions managed by us. Keep the original caches for restoring the default.
function switchCaches(browser, from, to) {
    const owned = Array.isArray(from) ? from : [from];
    if (to) {
        if (!/^[a-z]:\\/i.test(to) || basename(to) !== "Canvas75Cache" || info(to)?.isSymbolicLink()) throw Error("CACHE_PATH");
        checkCachePath(to);
        if (!info(to)) mkdirSync(to);
        writable(to);
        if (!info(join(to, cacheMarker))) writeFileSync(join(to, cacheMarker), "Canvas75", { flag: "wx" });
        for (const name of cacheNames) {
            const dir = join(to, name);
            if (info(dir)?.isSymbolicLink()) throw Error("CACHE_LINK");
            mkdirSync(dir, { recursive: true });
        }
    }
    for (const name of cacheNames) {
        const slot = join(browser, name);
        const original = join(browser, ".default-" + name);
        const item = info(slot);
        if (item?.isSymbolicLink()) {
            const link = normalize(readlinkSync(slot).replace(/^\\\\\?\\/, ""));
            if (to && same(link, join(to, name))) continue;
            if (!owned.some(root => root && same(link, join(root, name)))) throw Error("FOREIGN_LINK");
            unlinkSync(slot);
        } else if (item && to) {
            if (!item.isDirectory() || info(original)) throw Error("CACHE_COLLISION");
            renameSync(slot, original);
        }
        if (to) symlinkSync(join(to, name), slot, "junction");
        else if (!info(slot) && info(original)?.isDirectory()) renameSync(original, slot);
    }
}

async function identity(root) {
    const data = JSON.parse(await readFile(join(root, "workspace", "workspace.json"), "utf8"));
    if (data.schemaVersion !== 1 || typeof data.id !== "string" || !data.id) throw Error("INVALID_WORKSPACE");
    return data.id;
}
async function digest(path) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest("hex");
}

// At startup the desktop server has not opened the workspace. Use the same exclusive lock as FsStorage.
async function copyWorkspace(source, destination, progress) {
    if (inside(destination.root, source) || info(destination.root) || !same(realpathSync(dirname(destination.root)), dirname(destination.root)))
        throw Error("TARGET_CHANGED");
    const { tryLock } = createRequire(join(import.meta.dirname, "cli", "package.json"))("fs-native-extensions");
    const lock = await open(join(source, "workspace", ".canvas.lock"), "a+");
    let stage;
    try {
        if (!tryLock(lock.fd)) throw Error("WORKSPACE_LOCKED");
        if (await identity(source) !== destination.id) throw Error("IDENTITY_CHANGED");
        const dirs = [], files = [];
        let total = 0;
        async function collect(relative) {
            const path = join(source, relative);
            const stat = await lstat(path);
            if (stat.isSymbolicLink()) throw Error("UNSAFE_LINK");
            if (stat.isDirectory()) {
                dirs.push(relative);
                for (const name of await readdir(path)) {
                    if (relative === "workspace" && [".canvas.lock", ".canvas.url"].includes(name)) continue;
                    await collect(join(relative, name));
                }
            } else if (stat.isFile()) {
                total += stat.size;
                files.push({ relative, stat });
            } else throw Error("UNKNOWN_FILE");
        }
        await collect("workspace");
        if (info(join(source, "versions"))) await collect("versions");
        const disk = await statfs(dirname(destination.root));
        if (disk.bavail * disk.bsize < total) throw Error("NO_SPACE");
        stage = await mkdtemp(join(dirname(destination.root), ".Canvas75-transfer-"));
        for (const dir of dirs) await mkdir(join(stage, dir));
        let done = 0;
        for (const { relative, stat } of files) {
            const src = join(source, relative), dest = join(stage, relative);
            await copyFile(src, dest, constants.COPYFILE_EXCL);
            if (await digest(src) !== await digest(dest)) throw Error("VERIFY_FAILED");
            await utimes(dest, stat.atime, stat.mtime);
            done += stat.size;
            progress(Math.floor(100 * done / total));
        }
        if (await identity(stage) !== destination.id || info(destination.root)) throw Error("TARGET_CHANGED");
        await rename(stage, destination.root);
        stage = null;
    } catch (error) {
        if (stage) error.stage = stage;
        throw error;
    } finally { await lock.close(); }
}

export function desktopPaths(home, app, dialog, shell) {
    const state = join(home, "state", "storage-paths.json");
    const browser = join(home, "browser");
    const systemDownloads = app.getPath("downloads");
    let config = {};
    try { config = JSON.parse(readFileSync(state, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw Error("STORAGE_CONFIG"); }
    if (!config || typeof config !== "object" || Array.isArray(config)) throw Error("STORAGE_CONFIG");
    const root = () => config.data?.root || home;
    const downloads = () => config.downloads || systemDownloads;
    const save = patch => {
        const next = { ...config, ...patch };
        const temp = state + "." + randomUUID();
        writeFileSync(temp, JSON.stringify(next), { flag: "wx", flush: true });
        renameSync(temp, state);
        config = next;
    };
    let cacheWarning = "";
    // Run after the single-instance lock, before Chromium initializes its disk caches.
    if (config.cache || config.nextCache !== undefined) {
        const target = config.nextCache === undefined ? config.cache : config.nextCache;
        try {
            switchCaches(browser, config.cache, target);
            if (config.nextCache !== undefined) save({ cache: target, nextCache: undefined });
        } catch {
            switchCaches(browser, [target, config.cache], null);
            save({ cache: null, nextCache: undefined });
            cacheWarning = "所选磁盘不可用或无法建立缓存目录，已恢复本机默认缓存。";
        }
    }

    // 单次导出只接受系统选择器返回的目录或当前下载目录，不接受页面传入的任意路径。
    let exportFolder;
    const transfers = new Map();
    async function finishExport(id, discard) {
        const entry = transfers.get(id);
        if (!entry) return;
        transfers.delete(id);
        await entry.file.close();
        if (discard) await unlink(entry.path);
    }
    async function beginExport({ folder, name }) {
        const target = folder === downloads() ? downloads() : exportFolder;
        if (!target || target !== folder || !same(realpathSync(target), target)) throw Error("INVALID_LOCATION");
        if (typeof name !== "string" || basename(name) !== name || /[<>:"/\\|?*\x00-\x1f]/.test(name) ||
            /^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i.test(name) ||
            !/\.(mp4|mov|webm|m4v|png|jpg|webp|gif|mp3|wav|ogg|txt|json|bin)$/i.test(name)) throw Error("INVALID_NAME");
        const parts = parse(name);
        for (let n = 0; ; n++) {
            const path = join(target, n ? parts.name + " (" + n + ")" + parts.ext : name);
            try {
                const file = await open(path, "wx");
                const id = randomUUID();
                transfers.set(id, { file, path });
                return id;
            } catch (error) {
                if (error.code !== "EEXIST") throw error;
            }
        }
    }
    function bindDownloads(wc) {
        const clearExports = () => {
            exportFolder = undefined;
            for (const id of transfers.keys()) void finishExport(id, true).catch(() => {});
        };
        wc.on("render-process-gone", clearExports);
        wc.on("destroyed", clearExports);
        wc.on("did-start-navigation", (_, _url, sameDocument, mainFrame) => {
            if (mainFrame && !sameDocument) clearExports();
        });
        const reserved = new Set();
        wc.session.setDownloadPath(existsSync(downloads()) ? downloads() : systemDownloads);
        wc.session.on("will-download", (_event, item, sender) => {
            if (sender !== wc || !config.downloads) return;
            const folder = downloads();
            const name = basename(item.getFilename()).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "");
            if (!name || !existsSync(folder)) return;
            const parts = parse(name);
            const localMedia = item.getURL().startsWith("blob:http://127.0.0.1:17571/") &&
                /^\.(png|webp|jpg|jpeg|gif|avif|mp4|webm|mov|m4v|mp3|wav|m4a|aac|ogg|flac|zip)$/i.test(parts.ext);
            if (!localMedia) { item.setSaveDialogOptions({ defaultPath: join(folder, name) }); return; }
            let target = join(folder, name);
            let index = 1;
            while (info(target) || reserved.has(target.toLowerCase())) {
                target = join(folder, parts.name + " (" + index++ + ")" + parts.ext);
            }
            reserved.add(target.toLowerCase());
            item.once("done", () => reserved.delete(target.toLowerCase()));
            item.setSavePath(target);
        });
    }

    async function prepare(win, progress) {
        if (cacheWarning) await dialog.showMessageBox(win, { type: "warning", message: cacheWarning });
        if (config.data && await identity(root()) !== config.data.id) throw Error("MISSING_WORKSPACE");
        if (!config.pending) return;
        const target = config.pending;
        const deferClose = event => event.preventDefault();
        win.on("close", deferClose);
        try {
            progress(0);
            await copyWorkspace(root(), target, progress);
            save({ data: target, pending: undefined });
        } catch (error) {
            save({ pending: undefined });
            const reason = error.message === "WORKSPACE_LOCKED" ? "原工作区正在使用。" :
                error.message === "NO_SPACE" || error.code === "ENOSPC" ? "目标磁盘空间不足。" :
                "请检查目标文件夹、磁盘连接和权限。";
            await dialog.showMessageBox(win, { type: "warning", message: "迁移未完成，继续使用原工作区。",
                detail: reason + (error.stage ? "\n未完成的临时副本位于 " + error.stage : "") });
        } finally {
            win.removeListener("close", deferClose);
        }
    }

    const describe = () => ({
        downloads: downloads(), customDownloads: !!config.downloads,
        cache: config.cache || browser, customCache: !!config.cache,
        nextCache: config.nextCache === undefined ? undefined : config.nextCache || browser,
        workspace: join(root(), "workspace"), pending: config.pending?.root,
    });
    let choosing = false;
    async function settings(win, request) {
        const { action, kind } = request || {};
        if (action === "list") return describe();
        if (kind === "downloads") {
            if (action === "export-start") return beginExport(request);
            if (action === "export-write") {
                const entry = transfers.get(request.id);
                if (!entry || !(request.bytes instanceof Uint8Array)) throw Error("INVALID_EXPORT");
                await entry.file.writeFile(request.bytes);
                return;
            }
            if (action === "export-cancel") return finishExport(request.id, true);
            if (action === "export-done") {
                if (!transfers.has(request.id)) throw Error("INVALID_EXPORT");
                return finishExport(request.id, false);
            }
        }
        if (choosing || !["downloads","cache","workspace"].includes(kind)) throw Error("BUSY");
        choosing = true;
        try {
            if (action === "open") {
                if (await shell.openPath(describe()[kind])) throw Error("OPEN_FAILED");
            } else if (action === "cancel") {
                if (kind === "workspace") save({ pending: undefined });
                if (kind === "cache") save({ nextCache: undefined });
            } else if (action === "reset") {
                if (kind === "downloads") {
                    save({ downloads: undefined });
                    win.webContents.session.setDownloadPath(systemDownloads);
                } else if (kind === "cache") save({ nextCache: config.cache ? null : undefined });
            } else if (action === "choose" || (kind === "downloads" && action === "export-choose")) {
                const labels = { downloads:"选择文件下载目录", cache:"选择缓存所在文件夹", workspace:"选择工作区迁入位置" };
                const once = action === "export-choose";
                const choice = await dialog.showOpenDialog(win, { title: once ? "选择本次保存文件夹" : labels[kind],
                    defaultPath: once ? exportFolder || downloads() : undefined, properties: ["openDirectory","createDirectory"] });
                if (choice.canceled || !choice.filePaths[0]) return once ? null : describe();
                const parent = realpathSync(choice.filePaths[0]);
                const exeDir = dirname(process.execPath);
                const appDir = /^app-[a-f0-9]{32}$/i.test(basename(exeDir)) ? dirname(exeDir) : exeDir;
                if (!/^[a-z]:\\/i.test(parent) || inside(parent, home) || inside(parent, root()) || inside(parent, appDir) ||
                    (kind !== "cache" && [config.cache, config.nextCache].some(cache => cache && inside(parent, cache))))
                    throw Error("INVALID_LOCATION");
                writable(parent);
                if (once) {
                    exportFolder = parent;
                    return parent;
                }
                if (kind === "downloads") {
                    save({ downloads: parent });
                    win.webContents.session.setDownloadPath(parent);
                } else if (kind === "cache") {
                    const path = basename(parent) === "Canvas75Cache" ? parent : join(parent, "Canvas75Cache");
                    checkCachePath(path);
                    save({ nextCache: config.cache && same(path,config.cache) ? undefined : path });
                } else {
                    const path = join(parent, "Canvas75Data");
                    if (info(path) || inside(path,root())) throw Error("TARGET_EXISTS");
                    const id = await identity(root());
                    const answer = await dialog.showMessageBox(win, { type:"question", message:"下次启动时迁移完整工作区？",
                        detail:"目标位置\n"+path+"\n\n画布、素材、工作区配置和历史备份会复制到这里。请选择自己信任的磁盘。校验通过后才会切换，原文件保留。请先等生成结束，再保存并退出软件。",
                        buttons:["安排迁移","取消"], defaultId:1, cancelId:1 });
                    if (answer.response === 0) save({ pending:{ root:path, id } });
                }
            }
            return describe();
        } finally { choosing = false; }
    }
    return { bindDownloads, prepare, settings, workspace: () => join(root(), "workspace") };
}
