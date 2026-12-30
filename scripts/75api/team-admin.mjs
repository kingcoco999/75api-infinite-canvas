import { dropEditor, editorFor, editBoard, markPersonal } from "./personal-editor.mjs";
import { createHash, randomUUID, subtle } from "node:crypto";
import { appendFile, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { history, withdraw, revisionFile, revisionId } from "./snapshot-history.mjs";
import { authenticate } from "./admin-account.mjs";
import { listCodes, manageCodes, linkedDevices } from "./canvas-codes.mjs";
import { desktopStatus, publishDesktop } from "./desktop-releases.mjs";

const sha = value => createHash("sha256").update(value).digest("hex");
export const memberId = key => sha("canvas-team-member:" + key);
export const authFor = key => "Bearer " + sha("canvas-team-v1:" + key);
export const snapshotName = /^[a-f0-9]{64}\.[a-f0-9]{64}$/;
export function signalDashboard(team) {
    for (const [response, session] of team.dashboards ?? []) {
        if (!team.sessions.has(session)) response.end();
        else response.write("1\n");
    }
}

export async function jsonBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString());
}

export function audit(team, actor, action) {
    if (!team.log) return;
    const line = JSON.stringify({ time: Date.now(), actor, action });
    team.logging = (team.logging ?? Promise.resolve()).then(() => appendFile(team.log, line + "\n", { mode: 0o600 }))
        .catch(() => { team.logError = true; });
}

export function closeRejected(team) {
    const active = new Set(linkedDevices(team).filter(d => d.active).map(d => memberId(d.key)));
    for (const client of team.clients ?? []) {
        if (active.has(client.id)) continue;
        dropEditor(client);
        client.res.end('{"event":"revoked"}\n');
        team.clients.delete(client);
    }
}

export function trackClient(team, member, version, res) {
    const client = { stream:randomUUID(), id: memberId(member.key), device: member.device, version, since: Date.now(), res };
    const alreadyOnline = [...team.clients].some(c => c.id === client.id);
    team.clients.add(client);
    if (!alreadyOnline) audit(team, member.name, "设备上线");
    const pulse = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) res.write('{"event":"ping"}\n');
    }, 15000);
    pulse.unref();
    res.on("close", () => { clearInterval(pulse); dropEditor(client); team.clients.delete(client); signalDashboard(team); });
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.write(JSON.stringify({ event: "connected", stream:client.stream, name: member.name, heartbeat: true }) + "\n");
    signalDashboard(team);
}

export async function decode(key, label, bytes) {
    const cipher = await subtle.importKey("raw", Buffer.from(key, "hex"), "AES-GCM", false, ["decrypt"]);
    const plain = await subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: Buffer.from(label) }, cipher, bytes.subarray(12));
    return JSON.parse(Buffer.from(plain).toString("utf8"));
}

const pages = new Map([
    ["/", ["index.html", "text/html"]],
    ["/admin.css", ["admin.css", "text/css"]],
    ["/admin.js", ["admin.js", "text/javascript"]],
    ["/office-ui.js", ["office-ui.js", "text/javascript"]],
    ["/office.css", ["office.css", "text/css"]],
    ["/viewer.js", ["viewer.js", "text/javascript"]],
]);

// Only dispatched for the loopback listener after checking the peer, Host and Origin.
export async function adminRoute({ req, res, send, team, directory, listing, remove }) {
    const route = req.url.split("?")[0];
    const get = req.method === "GET";
    if ((get || req.method === "HEAD") && pages.has(route)) {
        const [file, type] = pages.get(route);
        const data = await readFile(new URL("./admin/" + file, import.meta.url));
        res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Content-Type", type + "; charset=utf-8");
        return res.end(data);
    }
    const session = req.headers.authorization?.match(/^Session ([a-f0-9]{64})$/)?.[1];
    const authenticated = !!session && team.sessions.has(session);
    if (get && route === "/manage/auth") {
        return send(200, { app: "Canvas75-Team", version: team.version, setup: !team.account, authenticated });
    }
    if (req.method === "POST" && ["/manage/login", "/manage/setup", "/manage/account"].includes(route)) {
        if (req.headers.origin !== "http://" + req.headers.host || !req.headers["content-type"]?.startsWith("application/json")) return send(403);
        if (route === "/manage/account" && !authenticated) return send(401);
        return await authenticate(team, route.slice("/manage/".length), await jsonBody(req), send);
    }
    if (!authenticated) return send(401);
    if (team.office && (route === "/manage/office" || route.startsWith("/manage/office/")))
        return team.office.admin(req,res,route.slice("/manage/office".length),send,session);
    if (get && route === "/manage/changes") {
        team.dashboards.set(res, session);
        res.on("close", () => team.dashboards.delete(res));
        res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        res.write("0\n");
        return;
    }
    if (req.method === "POST" && route === "/manage/logout") {
        team.sessions.delete(session);
        signalDashboard(team);
        return send(200, {});
    }
    if (req.method === "POST" && route === "/manage/codes") return await manageCodes(team, await jsonBody(req), send);
    if (req.method === "POST" && route === "/manage/publish-desktop") {
        const { version } = await jsonBody(req);
        try { await publishDesktop(team, version); }
        catch { return send(409, { error: "请检查本地安装包、发布签名和版本号，再刷新重试。" }); }
        audit(team, "管理员", "发布桌面版 " + version);
        signalDashboard(team);
        return send(200, {});
    }
    if (req.method === "POST" && route === "/manage/network") {
        const { address } = await jsonBody(req);
        await team.selectNetwork(address);
        audit(team, "管理员", "修改办公网卡");
        return send(200, {});
    }
    if (req.method === "POST" && route === "/manage/notify") {
        const { id } = await jsonBody(req);
        let count = 0;
        for (const c of team.clients) {
            if (id && id !== c.id) continue;
            c.res.write('{"event":"update"}\n');
            count++;
        }
        if (count) audit(team, "管理员", "发送检查更新提醒");
        return send(200, { count });
    }
    const owners = new Map([...team.members, ...linkedDevices(team, true)].map(m => [memberId(m.key), m]));
    owners.set(memberId(team.secret), { key: team.secret, name: "管理员" });
    if(req.method==="POST" && (route==="/manage/personal-device" || route.startsWith("/manage/board-edit/"))){
        if(req.headers.origin!=="http://"+req.headers.host || !req.headers["content-type"]?.startsWith("application/json"))return send(403);
        if(route==="/manage/personal-device"){
            const {id,on}=await jsonBody(req);
            const bound=linkedDevices(team).find(m=>memberId(m.key)===id);
            await markPersonal(team,bound,id,on,send);
            signalDashboard(team);
            return;
        }
        const id=route.slice("/manage/board-edit/".length);
        if(!snapshotName.test(id))return send(404);
        const member=linkedDevices(team).find(m=>memberId(m.key)===id.split(".")[0]&&m.active);
        if(!member)return send(403);
        const meta=await listing(join(directory,id));
        const summary=await decode(member.key,id+"/summary",Buffer.from(meta.info,"base64"));
        return await editBoard({team,req,send,id,member,summary,session});
    }
    if (get && route === "/manage") {
        const members = linkedDevices(team).map(m => ({
            id: memberId(m.key), name: m.name, active: m.active, device: m.device.slice(0, 8),
            codeId: m.codeId, version: m.version, redeemed: m.redeemed, personal:team.personal?.has(memberId(m.key))===true,
        }));
        const snapshots = [];
        for (const id of await readdir(directory)) {
            if (!snapshotName.test(id)) continue;
            const owner = id.split(".")[0], member = owners.get(owner);
            const entry = { id, owner, author: member ? member.name + (member.removed ? "（已解绑）" : "") : "未知成员" };
            try {
                const meta = await listing(join(directory, id));
                const summary = await decode(member.key, id + "/summary", Buffer.from(meta.info, "base64"));
                const editor=summary.personal && summary.revision && member?.active && editorFor(team,owner);
                snapshots.push({ ...entry, editable:!!editor, opened:editor?.opened===id, updated: meta.updated, title: summary.title, count: summary.count, prompts: !!summary.prompts, personal: summary.personal === true });
            } catch { snapshots.push({ ...entry, damaged: true, title: "快照无法读取" }); }
        }
        const devices = Array.from(new Map(Array.from(team.clients, c => [c.id + c.device, {
            id: c.id, device: c.device.slice(0, 8), version: c.version, since: c.since,
        }])).values());
        await team.logging;
        const raw = await readFile(team.log, "utf8").catch(err => { if (err.code !== "ENOENT") throw err; return ""; });
        const events = raw.split("\n").filter(Boolean).flatMap(s => { try { return [JSON.parse(s)]; } catch { return []; } }).reverse();
        return send(200, { username: team.account.username, members, devices, codes: listCodes(team), snapshots: snapshots.sort((a, b) => (b.updated || 0) - (a.updated || 0)),
            events, desktop: await desktopStatus(team), cloud: !!team.cloud, logError: !!team.logError, version: team.version, address: team.address, networks: team.networks, notice: team.notice });
    }
    const [id, version, extra] = route.slice("/manage/snapshots/".length).split("/");
    if (extra || (version && (!get || (version !== "history" && !revisionId.test(version))))) return send(404);
    if (!route.startsWith("/manage/snapshots/") || !snapshotName.test(id)) return send(404);
    if (req.method === "DELETE") {
        await withdraw(directory, id);
        signalDashboard(team);
        audit(team, "管理员", "撤回快照 · " + (owners.get(id.split(".")[0])?.name || "未知成员"));
        return send(200, {});
    }
    if (!get) return send(405);
    if (version === "history") return send(200, await history(directory,id));
    const data = await readFile(version ? revisionFile(directory,id,version) : join(directory, id));
    const author = owners.get(id.split(".")[0]);
    const graph = await decode(author.key, id + "/graph", data.subarray(4 + data.readUInt32BE()));
    audit(team, "管理员", (version ? "查看历史版本 · " : "查看画布 · ") + author.name);
    return send(200, { ...graph, author: author.name });
}
