import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { denied } from "./office-ledger.mjs";

const mime = new Set(["image/png","image/jpeg","image/webp","image/gif","image/avif","video/mp4","video/webm","video/quicktime"]);
const assetId = /^[a-f0-9-]{36}$/;
const groups = ["role", "scene", "product", "other"];
const tag = input => String(input ?? "").trim().replace(/[\r\n\t]/g," ").normalize("NFC");
export class OfficeAssets {
    constructor(dir, changed) { this.dir = dir; this.changed = changed; }
    async list() {
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const files = (await readdir(this.dir)).filter(file => /^[a-f0-9-]{36}\.json$/.test(file));
        const items = await Promise.all(files.map(async file => {
            try { return JSON.parse(await readFile(join(this.dir, file), "utf8")); }
            catch (e) { if (e.code !== "ENOENT") throw e; }
        }));
        return items.filter(Boolean).sort((a,b) => b.created - a.created);
    }
    async serve(req, res, route, send, owner, authorized) {
        if (route === "/assets" && req.method === "GET") return send(200, await this.list());
        if (route === "/assets" && req.method === "POST") {
            const type = req.headers["content-type"]?.split(";")[0];
            if (!mime.has(type)) throw denied(400, "请选择常用的图片或视频文件。");
            let meta;
            try { meta = JSON.parse(Buffer.from(req.headers["x-canvas-meta"], "base64").toString()); }
            catch { throw denied(400, "请填写素材信息。"); }
            const name = tag(meta.name);
            if (!name || !groups.includes(meta.group)) throw denied(400, "请填写名称并选择素材类别。");
            const aliases = [...new Set(String(meta.aliases ?? "").split(/[,，、\n]/).map(tag).filter(Boolean))];
            const id = randomUUID(), file = join(this.dir,id);
            await mkdir(this.dir, { recursive: true, mode: 0o700 });
            const stream = createWriteStream(file, { mode: 0o600, flags:"wx" });
            try {
                await pipeline(req, stream);
                if (!stream.bytesWritten) throw denied(400, "不能上传空文件。");
                const item = { id, name, group: meta.group, aliases, type, bytes: stream.bytesWritten, created: Date.now(), author: owner ?? "管理员" };
                await writeFile(file + ".part", JSON.stringify(item), { mode: 0o600, flag:"wx" });
                if (!authorized()) throw denied(403, "设备授权已变更。");
                await rename(file + ".part", file + ".json");
                this.changed(owner ?? "管理员", "添加共享素材 · " + name);
                return send(201, item);
            } catch (e) {
                await rm(file,{force:true});
                await rm(file + ".part",{force:true});
                throw e;
            }
        }
        const id = route.slice("/assets/".length);
        if (!route.startsWith("/assets/") || !assetId.test(id)) throw denied(404, "素材不存在。");
        const file = join(this.dir, id);
        const item = JSON.parse(await readFile(file + ".json","utf8"));
        if (req.method === "DELETE" && owner === null) {
            await rm(file + ".json");
            await rm(file, {force:true});
            this.changed("管理员", "删除共享素材 · " + item.name);
            return send(200, {});
        }
        if (req.method !== "GET" || !mime.has(item.type)) throw denied(403, "仅管理台可删除素材。");
        res.setHeader("Content-Type", item.type);
        res.setHeader("Content-Disposition", "attachment");
        res.setHeader("Content-Length", item.bytes);
        await pipeline(createReadStream(file), res);
    }
}
