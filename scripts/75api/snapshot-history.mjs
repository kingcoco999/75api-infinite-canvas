import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

// Operations targeting one encrypted snapshot must commit in order. The authenticated
// encryption context remains the original ID, including for older revisions.
const writes = new Map();
export async function serialized(file, action) {
    const current = (writes.get(file) || Promise.resolve()).then(action, action);
    writes.set(file, current);
    try { return await current; }
    finally { if (writes.get(file) === current) writes.delete(file); }
}
const folder = (dir,id) => join(dir, "history", id);
export const revisionId = /^[a-f0-9-]{36}$/;
export const revisionFile = (dir,id,version) => join(folder(dir,id), version);
export async function saveRevision(dir,id) {
    await mkdir(folder(dir,id),{recursive:true,mode:0o700});
    await copyFile(join(dir,id),revisionFile(dir,id,randomUUID()));
}
export async function history(dir,id) {
    const names = await readdir(folder(dir,id)).catch(e => { if (e.code === "ENOENT") return []; throw e; });
    const rows = await Promise.all(names.filter(key=>revisionId.test(key)).map(async key =>
        ({key, saved:(await stat(revisionFile(dir,id,key))).mtimeMs})));
    return rows.sort((a,b)=>b.saved-a.saved);
}
export async function withdraw(dir,id) {
    return serialized(join(dir,id), async () => {
        const versions = await history(dir,id);
        for (const v of versions) await rm(revisionFile(dir,id,v.key),{force:true});
        await rm(join(dir,id),{force:true});
    });
}
