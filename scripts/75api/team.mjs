// Independent of the workbench, its workspace and its model gateway.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { pipeline } from "node:stream/promises";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const port = 17479;
const namePattern = /^[a-f0-9]{64}\.[a-f0-9]{64}$/;
const sha = value => createHash("sha256").update(value).digest("hex");
const privateIP = ip => /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);

// Each file contains a small encrypted listing followed by the encrypted graph.
// Reading the directory never loads the previews into memory.
async function listing(path) {
    const file = await open(path, "r");
    try {
        const stat = await file.stat();
        const header = Buffer.alloc(4);
        if ((await file.read(header)).bytesRead !== 4) return;
        const size = header.readUInt32BE();
        if (size < 28 || stat.size < 4 + size + 28) return;
        const info = Buffer.alloc(size);
        if ((await file.read(info)).bytesRead !== size) return;
        return { info: info.toString("base64"), updated: stat.mtimeMs };
    } finally { await file.close(); }
}

const memberId = key => sha("canvas-team-member:" + key);
const authFor = key => "Bearer " + sha("canvas-team-v1:" + key);

export function teamHandler(directory, team, address) {
    const host = address === "127.0.0.1";
    return async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        const send = (status, value) => {
            res.writeHead(status, { "Content-Type": "application/json" });
            res.end(JSON.stringify(value));
        };
        try {
            const remote = req.socket.remoteAddress;
            if (req.headers.host !== address + ":" + port || req.headers.origin ||
                (host ? remote !== "127.0.0.1" : !privateIP(remote))) return send(403);
            const token = req.headers.authorization || "";
            const admin = host && token === authFor(team.secret);
            const member = team.members.find(item => token === authFor(item.key));
            if (!admin && !member) return send(401);
            if (member && !member.active) return send(403);
            const owner = memberId(admin ? team.secret : member.key);
            const canRead = id => admin || id.startsWith(owner + ".");
            if (admin && req.method === "POST" && req.url === "/v1/team/members") {
                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                const command = JSON.parse(Buffer.concat(chunks).toString());
                const name = typeof command?.name === "string" ? command.name.trim() : "";
                if (team.saving) return send(409);
                const next = team.members.slice();
                if (name) {
                    if (next.some(m => m.name === name)) return send(409);
                    next.push({ name, key: randomBytes(16).toString("hex"), active: true });
                } else {
                    const index = next.findIndex(m => memberId(m.key) === command?.id);
                    if (index < 0 || typeof command?.active !== "boolean") return send(400);
                    next[index] = { ...next[index], active: command.active };
                }
                team.saving = true;
                try {
                    await writeFile(team.file + ".part", JSON.stringify(next), { mode: 0o600 });
                    await rename(team.file + ".part", team.file);
                    team.members = next;
                } finally { team.saving = false; }
                return send(200, { saved: true });
            }
            if (req.method === "GET" && req.url === "/v1/team") {
                const items = [];
                for (const id of await readdir(directory)) {
                    if (!namePattern.test(id) || !canRead(id)) continue;
                    const meta = await listing(join(directory, id)).catch(() => undefined);
                    if (meta) items.push({ id, ...meta });
                }
                return send(200, {
                    admin, owner, name: admin ? "管理员" : member.name, items,
                    ...(admin ? { address: team.address, members: team.members.map(m => ({ ...m, id: memberId(m.key) })) } : {}),
                });
            }
            const id = req.url.slice("/v1/team/".length);
            if (!req.url.startsWith("/v1/team/") || !namePattern.test(id) || !canRead(id)) return send(404);
            const path = join(directory, id);
            if (req.method === "GET") {
                res.setHeader("Content-Type", "application/octet-stream");
                const file = createReadStream(path);
                await once(file, "open");
                return await pipeline(file, res);
            }
            if (req.method === "DELETE") {
                await rm(path, { force: true });
                return send(200, { removed: true });
            }
            if (req.method !== "PUT" || !id.startsWith(owner + ".")) return send(403);
            const temp = join(directory, randomUUID() + ".part");
            try {
                await pipeline(req, createWriteStream(temp, { flags: "wx", mode: 0o600 }));
                if (!await listing(temp)) return send(400);
                if (member && !team.members.some(m => m.key === member.key && m.active)) return send(403);
                await rename(temp, path);
                send(200, { saved: true });
            } finally { await rm(temp, { force: true }); }
        } catch (err) {
            if (res.headersSent) res.destroy();
            else if (!res.destroyed) send(err.code === "ENOENT" ? 404 : err instanceof SyntaxError ? 400 : 500);
        }
    };
}

async function start() {
    const ips = Object.entries(networkInterfaces()).flatMap(([label, entries]) =>
        entries.filter(e => e.family === "IPv4" && !e.internal && privateIP(e.address))
            .map(e => ({ label, address: e.address })));
    if (!ips.length) throw new Error("没有找到办公室局域网 IPv4 地址，请先连接办公网络。");
    let selected = ips[0];
    if (ips.length > 1) {
        const prompt = createInterface({ input: process.stdin, output: process.stdout });
        ips.forEach(({ label, address }, i) => console.log(i + 1, label, address));
        try { selected = ips[Number(await prompt.question("请选择办公网卡编号，不要选择 VPN 或虚拟网卡：")) - 1]; }
        finally { prompt.close(); }
        if (!selected) throw new Error("网卡编号无效。");
    }
    const home = join(process.env.LOCALAPPDATA || homedir(), "Canvas75-Team");
    const directory = join(home, "snapshots");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const keyFile = join(home, "team.key");
    try { await writeFile(keyFile, randomBytes(16).toString("hex"), { flag: "wx", mode: 0o600 }); }
    catch (err) { if (err.code !== "EEXIST") throw err; }
    const secret = (await readFile(keyFile, "utf8")).trim();
    if (!/^[a-f0-9]{32}$/.test(secret)) throw new Error("团队密钥文件异常，请从备份恢复。");
    const file = join(home, "members.json");
    const members = JSON.parse(await readFile(file, "utf8").catch(err => {
        if (err.code === "ENOENT") return "[]";
        throw err;
    }));
    if (!Array.isArray(members) || !members.every(m => typeof m?.name === "string" &&
        typeof m.active === "boolean" && /^[a-f0-9]{32}$/.test(m.key))) throw new Error("成员记录异常，请从备份恢复。");
    const team = { secret, file, members, address: selected.address };
    const servers = [];
    try {
        for (const ip of ["127.0.0.1", selected.address]) {
            const server = createServer(teamHandler(directory, team, ip));
            servers.push(server);
            server.listen(port, ip);
            await once(server, "listening");
        }
    } catch (err) {
        for (const server of servers) server.close();
        throw err;
    }
    console.log("团队画布已启动。请保持此窗口打开，关闭窗口即可停止。");
    console.log("在本机开发版打开「团队画布」，粘贴管理员连接码，在成员管理中添加成员并复制各自的邀请码。");
    console.log("管理员连接码（只限本机，请勿转发）：127.0.0.1/" + secret);
    console.log("办公网卡：" + selected.address);
    console.log("仅供可信办公室网络使用，请勿公开或转发端口。防火墙只允许专用网络 TCP " + port + "。");
    console.log("快照与密钥目录：" + home);
}

if (import.meta.main || (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
    start().catch(err => {
        console.error(err.code === "EADDRINUSE" ? "端口 17479 已占用，请确认团队窗口是否已打开。" : err.message);
        process.exitCode = 1;
    });
}
