// Independent of the workbench, its workspace and its model gateway.
import { randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { readPersonal, receiveEditor } from "./personal-editor.mjs";
import { openOffice } from "./office.mjs";
import { serialized, saveRevision, withdraw } from "./snapshot-history.mjs";
import { authenticate, loadAccount } from "./admin-account.mjs";
import { getCodes, linkedDevices, verifyCanvas } from "./canvas-codes.mjs";
import { adminRoute, decode, audit, authFor, closeRejected, signalDashboard, jsonBody, memberId, snapshotName, trackClient } from "./team-admin.mjs";
import { openCloud } from "./cloud-admin.mjs";
import { syncCloud } from "./canvas-codes.mjs";
import { pipeline } from "node:stream/promises";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const port = 17479;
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

export function teamHandler(directory, team, address) {
    const host = address === "127.0.0.1";
    team.sessions ??= new Set();
    team.clients ??= new Set();
    team.dashboards ??= new Map();
    team.onCodesChanged ??= () => { closeRejected(team); signalDashboard(team); };
    team.audit ??= (actor, event) => audit(team, actor, event);
    return async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        const send = (status, value) => {
            res.writeHead(status, { "Content-Type": "application/json" });
            res.end(JSON.stringify(value));
        };
        try {
            const remote = req.socket.remoteAddress;
            if (req.headers.host !== address + ":" + port ||
                (host ? remote !== "127.0.0.1" : !privateIP(remote))) return send(403);
            if (host && !req.url.startsWith("/v1/")) {
                if (req.headers.origin && req.headers.origin !== "http://127.0.0.1:" + port) return send(403);
                return await adminRoute({ req, res, send, team, directory, listing, remove: path => rm(path, { force: true }) });
            }
            if (req.headers.origin) return send(403);
            if (req.method === "POST" && req.url === "/v1/activation") return await verifyCanvas(team, await jsonBody(req), send);
            const [token, device, version] = (req.headers.authorization || "").split("~");
            const member = linkedDevices(team).find(item => token === authFor(item.key));
            if (!member) return send(401);
            if (!member.active || member.device !== device) return send(403);
            if (req.method === "GET" && team.releases && ["/v1/team/desktop/release.json", "/v1/team/desktop/Canvas75Setup.exe"].includes(req.url)) {
                const name = req.url.split("/").pop();
                const file = await open(join(team.releases, name), "r").catch(() => null);
                if (!file) return send(404);
                res.setHeader("Content-Type", name.endsWith(".json") ? "application/json" : "application/octet-stream");
                res.setHeader("Cache-Control", "no-store");
                return await pipeline(file.createReadStream(), res);
            }
            const owner = memberId(member.key);
            if(req.method==="POST" && req.url==="/v1/team/board-editor")
                return await receiveEditor({team,req,member,owner,send,decode,signalDashboard});
            const canRead = id => id.startsWith(owner + ".");
            if (req.url === "/v1/team/presence" && req.method === "GET") {
                if (!/^[a-f0-9]{32}$/.test(device) || !version || !/^[a-z0-9.+-]+$/i.test(version)) return send(400);
                return trackClient(team, member, version, res);
            }
            if (req.method === "GET" && req.url === "/v1/team") {
                const items = [];
                for (const id of await readdir(directory)) {
                    if (!snapshotName.test(id) || !canRead(id)) continue;
                    const meta = await listing(join(directory, id)).catch(() => undefined);
                    if (meta) items.push({ id, ...meta });
                }
                return send(200, {
                    admin: false, owner, name: member.name, items,
                });
            }
            const id = req.url.slice("/v1/team/".length);
            if (!req.url.startsWith("/v1/team/") || !snapshotName.test(id) || !canRead(id)) return send(404);
            const path = join(directory, id);
            if (req.method === "GET") {
                res.setHeader("Content-Type", "application/octet-stream");
                const file = createReadStream(path);
                await once(file, "open");
                return await pipeline(file, res);
            }
            if (req.method === "DELETE") {
                await withdraw(directory, id);
                audit(team, member.name, "撤回共享快照");
                signalDashboard(team);
                return send(200, { removed: true });
            }
            if (req.method !== "PUT" || !id.startsWith(owner + ".")) return send(403);
            const temp = join(directory, randomUUID() + ".part");
            try {
                await pipeline(req, createWriteStream(temp, { flags: "wx", mode: 0o600 }));
                if (!await listing(temp)) return send(400);
                if (!linkedDevices(team).some(m => m.key === member.key && m.active)) return send(403);
                await serialized(path, async () => {
                    if (!linkedDevices(team).some(m => m.key === member.key && m.active)) return send(403);
                    const existing = await listing(path).catch(e => { if (e.code !== "ENOENT") throw e; });
                    if (existing) await saveRevision(directory, id);
                    await rename(temp, path);
                    if (!existing) audit(team, member.name, "首次共享画布");
                    signalDashboard(team);
                    send(200, { saved: true });
                });
            } finally { await rm(temp, { force: true }); }
        } catch (err) {
            if (res.headersSent) res.destroy();
            else if (!res.destroyed) send(err.code === "ENOENT" ? 404 : err instanceof SyntaxError ? 400 : 500);
        }
    };
}

const homeUrl = "http://127.0.0.1:" + port + "/";
function openPanel() {
    if (process.argv.includes("--no-browser")) return;
    const browser = spawn(join(process.env.SystemRoot, "System32", "rundll32.exe"),
        ["url.dll,FileProtocolHandler", homeUrl], { windowsHide: true, stdio: "ignore", detached: true });
    browser.on("error", () => console.log("请手动打开 " + homeUrl));
    browser.unref();
}

// The window owns just the listeners it opened. Disconnected clients may still
// have pending writes, so release the ledger only after their handlers finish.
function teamLifetime(team) {
    const servers = new Set(), connections = new Set(), pending = new Set();
    const stopping = new AbortController();
    const { signal } = stopping;
    const track = handler => (req, res) => {
        if (signal.aborted) return res.destroy();
        const job = handler(req, res);
        pending.add(job);
        job.then(() => pending.delete(job), () => { pending.delete(job); res.destroy(); });
    };
    const watch = server => {
        if (signal.aborted) {
            server.close();
            throw new Error("管理后台已关闭。");
        }
        servers.add(server);
        server.once("close", () => servers.delete(server));
        server.on("connection", socket => {
            connections.add(socket);
            socket.once("close", () => connections.delete(socket));
        });
        return server;
    };
    const request = (url, options = {}) => fetch(url, {
        ...options, signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
    });
    let closed;
    async function stop() {
        stopping.abort();
        clearInterval(team.cloudTimer);
        const stopped = [...servers].map(server => new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections();
        }));
        for (const socket of connections) socket.destroy();
        await Promise.allSettled([...stopped, ...pending]);
        await team.syncingCloud?.catch(()=>{});
        await team.logging;
        team.sessions?.clear();
        team.office?.ledger.close();
    }
    return { track, watch, request, close: () => closed ??= stop() };
}

export async function startTeam({ integrated = false } = {}) {
    const version = (await readFile(new URL("../../VERSION", import.meta.url), "utf8")).trim();
    const home = join(process.env.LOCALAPPDATA || homedir(), "Canvas75-Team");
    const running = await fetch(homeUrl + "manage/auth", { redirect: "manual" }).catch(error => {
        if (error.cause?.code !== "ECONNREFUSED") throw error;
    });
    if (running) {
        const info = running.ok && await running.json().catch(() => null);
        if (info?.app !== "Canvas75-Team") throw new Error("17479 已被占用。若旧版团队窗口仍在运行，请关闭旧窗口再双击启动。");
        if (info.version !== version) throw new Error("其他版本的管理后台正在运行。请等生成任务结束，关闭原管理后台窗口后再启动 " + version + "。");
        if (integrated) throw new Error("管理后台已由其他程序启动。请先退出原来的管理服务，再双击 index。");
        openPanel();
        return;
    }
    const ips = Object.entries(networkInterfaces()).flatMap(([label, entries]) =>
        entries.filter(e => e.family === "IPv4" && !e.internal && privateIP(e.address))
            .map(e => ({ label, address: e.address })));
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
    const codeFile = join(home, "canvas-codes.json");
    const accountFile = join(home, "administrator.json");
    const team = {
        home, personal: await readPersonal(home),
        accountFile, account: await loadAccount(accountFile), releases: join(home, "releases"),
        codeFile, codes: await getCodes(codeFile),
        secret, file, members, address: "", networks: ips, log: join(home, "activity.jsonl"),
        version,
    };
    const lifetime = teamLifetime(team);
    team.office = await openOffice(home, team, lifetime.request);
    team.cloud = await openCloud(lifetime.request).catch(()=>undefined);
    if(team.cloud) {
        const refresh=()=>void syncCloud(team).catch(()=>{});
        refresh();
        team.cloudTimer=setInterval(refresh,5*60*1000);
        team.cloudTimer.unref();
    }
    const listenPanel = async address => {
        const server = createServer(lifetime.track(teamHandler(directory, team, address)));
        server.listen(port, address);
        await once(server, "listening");
        return lifetime.watch(server);
    };
    const listenOffice = async address => lifetime.watch(await team.office.listen(address, undefined, lifetime.track));
    try {
        await listenPanel("127.0.0.1");
        await listenOffice("127.0.0.1");
    } catch (error) {
        await lifetime.close();
        throw error;
    }
    const selection = join(home, "office-ip");
    let lan, secured;
    team.selectNetwork = async (address, save = true) => {
        if (address !== "" && !ips.some(entry => entry.address === address)) throw new Error("无效网卡");
        if (team.switching) throw new Error("正在切换网卡");
        team.switching = true;
        try {
            if (address !== team.address) {
                const next = address ? await listenPanel(address) : null;
                let service;
                try { service = address ? await listenOffice(address) : null; }
                catch (error) { next?.close(); next?.closeAllConnections(); throw error; }
                secured?.close();
                secured?.closeAllConnections();
                secured = service;
                lan?.close();
                lan?.closeAllConnections();
                lan = next;
                team.address = address;
            }
            if (save) await writeFile(selection, address);
            team.notice = "";
        } finally { team.switching = false; }
    };
    const saved = await readFile(selection, "utf8").catch(() => null);
    const preferred = saved === null && ips.length === 1 ? ips[0].address : saved;
    if (preferred && ips.some(entry => entry.address === preferred)) {
        await team.selectNetwork(preferred, false).catch(() => { team.notice = "办公网卡未能连接，请在网络设置中重新选择。"; });
    }
    if (integrated) return {
        url: homeUrl, close: lifetime.close,
        // Only the integrated desktop process can access these two methods.
        accountRevision: () => team.account?.salt,
        signIn: (first, input) => authenticate(team, first ? "setup" : "login", input,
            (status, body) => ({ status, body })),
    };
    console.log("管理后台已启动：" + homeUrl + "  保持窗口打开，关闭即可停止服务。");
    console.log(team.account ? "使用管理员账号和密码登录。" : "首次使用请在本机网页设置管理员账号和密码。");
    console.log(team.address ? "办公网卡：" + team.address : "当前仅本机可用，请在后台选择办公网卡。");
    console.log("仅供可信办公室网络使用，请勿将端口转发到公网。");
    openPanel();
}

if (import.meta.main || (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
    startTeam().catch(err => {
        console.error(err.code === "EADDRINUSE" ? "端口 17479 或 17480 已占用，请确认团队窗口是否已打开。" : err.message);
        process.exitCode = 1;
    });
}
