import { createHash, verify } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const standalone = existsSync(new URL("../../Canvas75/resources/app/publisher.pem", import.meta.url));
const source = fileURLToPath(new URL(standalone ? "../../" : "../../apps/desktop/dist/release", import.meta.url));
const publisher = new URL(standalone ? "../../Canvas75/resources/app/publisher.pem" : "../../apps/desktop/.canvas75-release/public.pem", import.meta.url);

async function manifest(folder) {
    const document = await readFile(join(folder, "release.json"), "utf8");
    const { payload, signature } = JSON.parse(document);
    if (!verify(null, Buffer.from(payload), await readFile(publisher), Buffer.from(signature, "base64"))) throw Error("INVALID_RELEASE");
    const { version, digest } = JSON.parse(payload);
    if (!/^v\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{64}$/.test(digest)) throw Error("INVALID_RELEASE");
    return { document, version, digest };
}
export async function desktopStatus(team) {
    if (!team.releases) return;
    const candidate = await manifest(source).catch(() => null);
    const active = await manifest(team.releases).catch(() => null);
    return { ready: candidate?.version, active: active?.version };
}
export async function publishDesktop(team, version) {
    if (!team.releases || team.publishing) throw Error("UNAVAILABLE");
    team.publishing = true;
    try {
        const file = await manifest(source);
        const active = await manifest(team.releases).catch(() => null);
        if (file.version !== version || (active && version.localeCompare(active.version, "en", { numeric: true }) <= 0)) throw Error("VERSION_CHANGED");
        await mkdir(team.releases, { recursive: true });
        const setup = join(team.releases, "Canvas75Setup.exe");
        const release = join(team.releases, "release.json");
        await copyFile(join(source, "Canvas75Setup.exe"), setup + ".part");
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(setup + ".part")) hash.update(chunk);
        if (hash.digest("hex") !== file.digest) throw Error("INVALID_PACKAGE");
        await writeFile(release + ".part", file.document);
        await rename(setup + ".part", setup);
        await rename(release + ".part", release);
    } finally { team.publishing = false; }
}
