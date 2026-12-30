import { createHash, verify } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, unlink, rmdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

function newer(version, current) {
    const local = current.replace(/^v/, "").split(".").map(Number);
    for (const [i, part] of version.replace(/^v/, "").split(".").entries()) {
        if (Number(part) !== local[i]) return Number(part) > local[i];
    }
    return false;
}

export function desktopUpdates(state, current, pubKey, repository, request) {
    if (!/^[\w-]+\/[\w.-]+$/.test(repository) || /\/\.{1,2}$/.test(repository)) throw Error("INVALID_REPOSITORY");
    const base = "https://github.com/" + repository + "/releases/";
    // Only discard our own installer cache, never a workspace or a rollback version.
    async function discard(folder) {
        await unlink(join(folder, "Canvas75Setup.exe")).catch(() => {});
        await rmdir(folder).catch(() => {});
    }
    async function cleanCache() {
        for (const entry of await readdir(state, { withFileTypes: true })) {
            if (entry.isDirectory() && /^update-[A-Za-z0-9]{6}$/.test(entry.name)) await discard(join(state, entry.name));
        }
    }
    const asset = (path, signal) => request(base + path, {
        credentials: "omit", cache: "no-store", redirect: "follow", signal,
    });
    async function check(signal) {
        const res = await asset("latest/download/release.json", signal);
        if (res.status === 404) return null;
        if (!res.ok) throw Error("CHECK_FAILED");
        const { payload, signature } = await res.json();
        if (typeof payload !== "string" || !verify(null, Buffer.from(payload), pubKey, Buffer.from(signature, "base64"))) {
            throw Error("INVALID_SIGNATURE");
        }
        const info = JSON.parse(payload);
        if (!/^v\d+\.\d+\.\d+$/.test(info.version) || !/^[a-f0-9]{64}$/.test(info.digest) || typeof info.notes !== "string") throw Error("INVALID_RELEASE");
        return info;
    }
    return {
        check,
        cleanCache,
        async download(version, signal, progress) {
            const info = await check(signal);
            if (!info || info.version !== version || !newer(info.version, current)) throw Error("RELEASE_CHANGED");
            // Use the signed tag even if another version is published during the download.
            const res = await asset("download/" + info.version + "/Canvas75Setup.exe", signal);
            if (!res.ok || !res.body) throw Error("DOWNLOAD_FAILED");
            const total = Number(res.headers.get("content-length")) || 0;
            const folder = await mkdtemp(join(state, "update-"));
            const file = join(folder, "Canvas75Setup.exe");
            try {
                const sha = createHash("sha256");
                let bytes = 0, last = -1;
                await pipeline(res.body, async function* (chunks) {
                    for await (const chunk of chunks) {
                        sha.update(chunk);
                        bytes += chunk.byteLength;
                        const step = Math.floor(total ? bytes * 100 / total : bytes / 1048576);
                        if (step !== last) { progress(bytes, total); last = step; }
                        yield chunk;
                    }
                }, createWriteStream(file, { flags: "wx" }), { signal });
                if (!bytes || (total && bytes !== total)) throw Error("DOWNLOAD_FAILED");
                if (sha.digest("hex") !== info.digest) throw Error("INVALID_PACKAGE");
                return { file, discard: () => discard(folder) };
            } catch (error) {
                await discard(folder);
                throw error;
            }
        },
    };
}
