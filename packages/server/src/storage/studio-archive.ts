import { createHash, randomUUID } from "node:crypto";
import { createReadStream, openAsBlob } from "node:fs";
import { copyFile, link, mkdir, readdir, realpath, rename, stat } from "node:fs/promises";
import path from "node:path";
import { mapCanvasResources } from "@infinite-canvas/shared/canvas/ops/archive-resources";
import { detachGeneration } from "@infinite-canvas/shared/canvas/ops/detach-generation";
import { canvasDocumentSchema, type CanvasDocument } from "@infinite-canvas/shared/canvas/schema/canvas";
import { archiveThreadSchema, type ArchiveThread } from "@infinite-canvas/shared/chat";
import { archiveResources, encodeWorkArchive, archiveResourceId, mapArchiveThread, type ArchiveResource } from "@infinite-canvas/shared/work-archive";
import type { StorageRecord } from "@infinite-canvas/shared/storage-data";
import { binaryFile, safeName, type FsStorage } from "./fs-storage.js";
import { readDiskJson, writeDiskJson } from "./records.js";

type Canvas = { kind: "canvas"; document: CanvasDocument; threads: ArchiveThread[] };
type Asset = { file: string; mime: string; bytes: number; revision?:string };
type Revision = { id: string; project: string; title: string; count: number; at: number; manual: boolean; signature: string };
type Copy = { canvas: Canvas; assets: Record<string, Asset> };
const hash = (data: string) => createHash("sha256").update(data).digest("hex");
const validId = (key: string) => /^[\w-]+$/.test(key);
const collection = (file: ArchiveResource) => file.collection === "plugin-files" ? "plugin-files:" + file.owner : file.collection;

async function checked(root: string, candidate: string) {
    const file = await realpath(candidate);
    const relative = path.relative(root, file);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw Error("WORKSPACE_PATH");
    return file;
}
async function names(dir: string): Promise<string[]> {
    return readdir(dir).catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return [];
        throw e;
    });
}
async function sourceAsset(root: string, resource: ArchiveResource): Promise<Asset> {
    const folder = resource.collection === "plugin-files" ? path.join("plugins/files", safeName(resource.owner)) : path.join("assets", resource.collection);
    const base = path.join(root, folder, safeName(resource.key));
    const info = await readDiskJson<StorageRecord<{ mime: string }>>(await checked(root, base + ".json"));
    if (!info?.value?.mime || info.key !== resource.key) throw Error("ASSET_MISSING");
    const file = await checked(root, binaryFile(base, info.value.mime));
    const meta = await stat(file);
    if (!meta.isFile()) throw Error("ASSET_MISSING");
    return { file, bytes: meta.size, mime: info.value.mime, revision:[meta.ino,meta.mtimeMs,meta.size].join("/") };
}
async function sourceCanvas(root: string, id: string) {
    if (!validId(id)) throw Error("INVALID_PROJECT");
    const record = await readDiskJson<StorageRecord<CanvasDocument>>(await checked(root, path.join(root, "projects", id + ".json")));
    if (!record?.value) return null;
    if (record.key !== id || record.value.id !== id || !canvasDocumentSchema.safeParse(record.value).success) throw Error("INVALID_PROJECT");
    return record.value;
}
async function sourceThreads(root: string) {
    const threads = new Map<string, ArchiveThread[]>();
    for (const name of await names(path.join(root, "chats"))) {
        if (!name.endsWith(".json")) continue;
        const row = await readDiskJson<StorageRecord<ArchiveThread>>(await checked(root, path.join(root, "chats", name)));
        const thread = row?.value;
        if (!thread || !archiveThreadSchema.safeParse(thread).success) continue;
        const list = threads.get(thread.projectId) ?? [];
        list.push(thread);
        threads.set(thread.projectId, list);
    }
    return threads;
}

export class StudioArchive {
    private readonly root: string;
    private readonly last = new Map<string, string>();
    private readonly issues = new Set<string>();
    private from?: { root: string; workspace: string; selection: Map<string, string> };
    private busy = false;
    private conversations?: Promise<Map<string, ArchiveThread[]>>;
    constructor(private storage: FsStorage) {
        this.root = path.join(path.dirname(storage.directory), "versions");
        storage.subscribe(change => {
            if (change.collection === "chats") this.conversations = undefined;
            if (["images","media"].includes(change.collection) || change.collection.startsWith("plugin-files:")) this.last.clear();
        });
        // Backups must not prevent an ordinary save when a source asset or disk is unavailable.
        storage.projectBackup = async doc => {
            try { await this.capture(doc, false); this.issues.delete(doc.id); }
            catch { this.issues.add(doc.id); this.conversations = undefined; }
        };
    }

    private async capture(doc: CanvasDocument, manual: boolean) {
        const home = await realpath(this.storage.directory);
        const conversations = await (this.conversations ??= sourceThreads(home));
        const canvas: Canvas = { kind: "canvas", document: doc, threads: conversations.get(doc.id) ?? [] };
        const signature = hash(JSON.stringify([{ ...doc, updatedAt: undefined }, canvas.threads]));
        if (!manual && this.last.get(doc.id) === signature) return;
        const objects = path.join(this.root, "objects");
        await mkdir(objects, { recursive: true });
        const assets: Copy["assets"] = {};
        for (const [key, resource] of archiveResources(canvas)) {
            const asset = await sourceAsset(home, resource);
            // The storage layer replaces files by rename. A new revision under the same key
            // gets its own object, while unchanged videos stay linked without extra bytes.
            const token = hash(key+"@"+asset.revision);
            const stored = path.join(objects, token);
            try { await link(asset.file, stored); }
            catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code !== "EEXIST") {
                    if (!["EXDEV", "ENOTSUP", "EPERM", "EACCES"].includes(code ?? "")) throw error;
                    const part = stored + "." + randomUUID() + ".tmp";
                    await copyFile(asset.file, part);
                    await rename(part, stored);
                }
            }
            if ((await stat(stored)).size !== asset.bytes) throw Error("BACKUP_INCOMPLETE");
            assets[key] = { ...asset, file: token };
        }
        const id = manual ? randomUUID() : hash(doc.id + signature + doc.updatedAt + JSON.stringify(assets));
        const item: Revision = { id, project: doc.id, title: doc.title, count: doc.nodes.length, at: Date.now(), manual, signature };
        const meta = path.join(this.root, "index", id + ".json");
        if (manual || !await readDiskJson<Revision>(meta)) {
            await writeDiskJson(path.join(this.root, "graphs", id + ".json"), { canvas, assets });
            await writeDiskJson(meta, item);
        }
        this.last.set(doc.id, signature);
    }

    async offlineList() {
        const rows = await this.storage.list("projects");
        return rows.flatMap(row => {
            const doc = row.value as CanvasDocument | null;
            if (!doc || !validId(row.key)) return [];
            return [{ id: row.key, title: doc.title, updatedAt: doc.updatedAt, count: doc.nodes.length }];
        }).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
    }

    async offlineProject(id: string, download: boolean) {
        const home = await realpath(this.storage.directory);
        const doc = await sourceCanvas(home, id);
        if (!doc) throw Error("MISSING_PROJECT");
        if (!download) return doc;
        const document = mapCanvasResources({ ...doc, nodes: doc.nodes.map(detachGeneration) }, ref => ref.key);
        const threads = (await sourceThreads(home)).get(id) ?? [];
        const entry = { kind: "canvas" as const, document, threads, activeThreadId: null,
            preferences: { viewport: { x:0, y:0, k:1 }, backgroundMode:"dots" as const, showImageInfo:true } };
        const files = [];
        for (const resource of archiveResources(entry).values()) {
            const asset = await sourceAsset(home, resource);
            files.push({resource, blob:await openAsBlob(asset.file,{type:asset.mime})});
        }
        return encodeWorkArchive({ entries:[entry], files });
    }

    async backup(project?: string) {
        const rows = project ? [await this.storage.read<CanvasDocument>("projects", project)] : await this.storage.list("projects");
        let saved = 0;
        for (const row of rows) {
            if (!row?.value) continue;
            try {
                await this.capture(row.value as CanvasDocument, true);
                this.issues.delete(row.key);
                saved++;
            } catch { this.issues.add(row.key); }
        }
        return { saved, failed: [...this.issues] };
    }

    async history() {
        const entries: Revision[] = [];
        const index = path.join(this.root, "index");
        let broken = 0;
        for (const entry of await names(index)) {
            if (!entry.endsWith(".json")) continue;
            const item = await readDiskJson<Revision>(path.join(index, entry)).catch(() => null);
            if (item && item.id + ".json" === entry) entries.push(item);
            else broken++;
        }
        return { entries: entries.sort((a, b) => b.at - a.at), failed: [...this.issues], broken };
    }

    // Only an Electron folder picker may supply this directory. Discovery never creates
    // a lock, edits the old workspace or reads private settings, scripts and credentials.
    async inspect(base: string) {
        this.from = undefined;
        let root = await realpath(base);
        if (!(await names(root)).includes("workspace.json")) root = await checked(root, path.join(root, "workspace"));
        if (root === await realpath(this.storage.directory)) throw Error("CURRENT_WORKSPACE");
        const info = await readDiskJson<{ schemaVersion: number; id: string }>(await checked(root, path.join(root, "workspace.json")));
        if (info?.schemaVersion !== 1 || !info.id) throw Error("INVALID_WORKSPACE");
        const selection = new Map<string, string>(), projects = [];
        let damaged = 0;
        for (const file of await names(path.join(root, "projects"))) {
            if (!file.endsWith(".json")) continue;
            const id = file.slice(0, -5);
            try {
                const doc = await sourceCanvas(root, id);
                if (!doc) continue;
                selection.set(id, doc.updatedAt);
                const imported = await this.storage.read<CanvasDocument>("projects", this.importId(info.id, doc));
                projects.push({ id, title: doc.title, count: doc.nodes.length, updatedAt: doc.updatedAt, imported: !!imported?.value });
            } catch { damaged++; }
        }
        this.from = { root, workspace: info.id, selection };
        return { projects: projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), damaged };
    }

    private importId(workspace: string, doc: CanvasDocument) {
        return "migrated-" + hash(JSON.stringify([workspace, doc.id, doc.updatedAt]));
    }

    async migrate(ids: string[]) {
        const from = this.from;
        if (!from || this.busy) throw Error("RESELECT_SOURCE");
        this.busy = true;
        const created: string[] = [], failed: string[] = [], skipped: string[] = [];
        try {
            const threads = await sourceThreads(from.root);
            for (const id of new Set(ids)) {
                try {
                    if (!from.selection.has(id)) throw Error("RESELECT_SOURCE");
                    const doc = await sourceCanvas(from.root, id);
                    if (!doc || doc.updatedAt !== from.selection.get(id)) throw Error("CHANGED");
                    const next = this.importId(from.workspace, doc);
                    if ((await this.storage.read("projects", next))?.value) { skipped.push(id); continue; }
                    const canvas: Canvas = { kind: "canvas", document: doc, threads: threads.get(id) ?? [] };
                    const assets: Copy["assets"] = {};
                    for (const [key, resource] of archiveResources(canvas)) assets[key] = await sourceAsset(from.root, resource);
                    await this.install({ canvas, assets }, next, doc.title);
                    created.push(next);
                } catch { failed.push(id); }
            }
            return { created, failed, skipped };
        } finally { this.busy = false; }
    }

    async recover(id: string) {
        if (!validId(id)) throw Error("INVALID_BACKUP");
        const copy = await readDiskJson<Copy>(path.join(this.root, "graphs", id + ".json"));
        if (!copy || !canvasDocumentSchema.safeParse(copy.canvas.document).success) throw Error("INVALID_BACKUP");
        for (const file of Object.values(copy.assets)) {
            if (!/^[0-9a-f]{64}$/.test(file.file)) throw Error("INVALID_BACKUP");
            file.file = await checked(this.root, path.join(this.root, "objects", file.file));
        }
        const newId = randomUUID();
        await this.install(copy, newId, copy.canvas.document.title + "（恢复副本）");
        return newId;
    }

    private async install({ canvas, assets }: Copy, id: string, title: string) {
        const mapping = new Map<string, string>();
        for (const [key, ref] of archiveResources(canvas)) {
            const asset = assets[key];
            if (!asset || (await stat(asset.file)).size !== asset.bytes) throw Error("MISSING_FILE");
            const next = ref.collection === "plugin-files" ? randomUUID() : (ref.collection === "images" ? "image:" : "file:") + randomUUID();
            await this.storage.saveAsset(collection(ref), next, createReadStream(asset.file), asset.mime, "studio");
            mapping.set(key, next);
        }
        const map = (resource: ArchiveResource) => mapping.get(archiveResourceId(resource))!;
        const document = mapCanvasResources(canvas.document, map);
        const now = new Date().toISOString();
        const threads = canvas.threads.map(thread => ({ ...mapArchiveThread(thread, map), id: randomUUID(), projectId: id }));
        const clean = { ...document, id, title, createdAt: now, updatedAt: now, nodes: document.nodes.map(detachGeneration) };
        await this.storage.installArchive({ target: { kind: "canvas", document: clean, threads }, files: [] }, "studio");
    }
}
