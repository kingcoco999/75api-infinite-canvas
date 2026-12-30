import express from "express";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { StudioAccess } from "./studio-access.js";
import { canvasActivation } from "./canvas-activation.js";
import { runCli } from "./cli.js";
import { StudioArchive } from "@infinite-canvas/server/storage/studio-archive";

const profile = process.env.CANVAS75_ACTIVATION_DIR;
if (!profile || !process.send) throw new Error("DESKTOP_HOST_REQUIRED");
const version = (await readFile(new URL("./VERSION", import.meta.url), "utf8")).trim();
await runCli({ create: async (_http, storage, tasks) => {
    const archive = new StudioArchive(storage);
    const send = (message: object) => { if (process.connected) process.send?.(message, () => {}); };
    const access = new StudioAccess(profile, version, state => {
        if (state.mode !== "online") tasks.channelUnavailable();
        send({ type:"studio-access", mode:state.mode });
    });
    const active = () => access.state.mode === "online" || (access.state.mode === "offline" && !!access.state.id);
    const unsubscribe = storage.subscribe(event => {
        if (event.collection === "task") send({ type: "studio-change", taskId: event.key });
    });
    process.on("message", async (message: { requestId?: string; action?: string; value?: unknown }) => {
        const { requestId, action, value } = message;
        if (!requestId) return;
        try {
            let result: unknown;
            if (action === "authorize") result = await access.check();
            else if (action === "authorize-submit") result = await access.check(true);
            else if (action === "access") result = access.state;
            else if (action === "revoke") result = await access.revoke();
            else if (!active()) throw Error("NOT_ACTIVE");
            else if (action === "personal-work" && access.state.id) result = await tasks.hasPersonalWork(access.state.id);
            else if (action === "usage-pending" && access.state.mode === "online" && access.state.id === value && typeof value === "string")
                result = await tasks.pendingUsage(value);
            else if (action === "usage-ack" && access.state.mode === "online" && access.state.id && Array.isArray(value))
                result = await tasks.confirmUsage(access.state.id, value);
            else if (action === "inspect" && typeof value === "string") result = await archive.inspect(value);
            else if (action === "migrate" && Array.isArray(value) && value.every(id => typeof id === "string")) result = await archive.migrate(value);
            else if (action === "history") result = await archive.history();
            else if (action === "recover" && typeof value === "string") result = await archive.recover(value);
            else if (action === "backup") result = await archive.backup(typeof value === "string" ? value : undefined);
            else if (action === "tasks") result = await tasks.overview();
            else if (action === "channel-ready") {
                tasks.managedOwner = value === "managed" ? access.state.id : undefined;
                tasks.personalOwner = value === "personal" ? access.state.id : undefined;
                result = await tasks.channelReady();
            }
            else if (action === "channel-unavailable") tasks.channelUnavailable();
            else if (action === "resume" && typeof value === "string") result = await tasks.resume(value);
            else if (action === "cancel" && typeof value === "string") result = await tasks.cancel(value);
            else throw Error("INVALID_ACTION");
            send({ type: "studio-result", requestId, result });
        } catch (error) {
            send({ type: "studio-result", requestId, error: error instanceof Error && error.message === "CURRENT_WORKSPACE" ?
                "这是当前工作区，请选择旧版工作区。" : action === "inspect" ? "请选择包含 workspace.json 的旧工作区，或它的上级目录。" :
                action === "recover" ? "恢复失败，请检查备份文件和素材是否完整。" : "操作未完成，请检查本地文件和磁盘空间。" });
        }
    });
    const ui = fileURLToPath(new URL("./ui/", import.meta.url));
    const router = express.Router();
    const guard = express.Router();
    const authentic = (req:express.Request) => !!process.env.CANVAS75_LOCAL_SESSION &&
        req.headers["x-canvas-session"] === process.env.CANVAS75_LOCAL_SESSION;
    guard.use(async (req,res,next) => {
        if (req.path === "/health") return next();
        if (req.path.startsWith("/__canvas75/offline/")) {
            if (!authentic(req) || access.state.mode !== "readonly" || req.method !== "GET") return void res.sendStatus(403);
            const name = req.path.slice("/__canvas75/offline/".length);
            if (name === "reconnect") {
                // 离线窗口仅获知是否需要重新加载。凭据与签名保留在本机服务中。
                const state = await access.check();
                res.setHeader("Cache-Control", "no-store");
                res.json({ reload: state.mode !== "readonly" });
                return;
            }
            if (name === "viewer.js") {
                res.type("js").send(await readFile(new URL("./offline.js",import.meta.url),"utf8"));
                return;
            }
            if (name === "projects") return void res.json(await archive.offlineList());
            const match = /^([\w-]+)(\.zip)?$/.exec(name);
            if (!match) return void res.sendStatus(404);
            try {
                const result = await archive.offlineProject(match[1],!!match[2]);
                if (result instanceof Blob) {
                    res.attachment("canvas-"+match[1]+".zip");
                    res.type("application/zip").send(Buffer.from(await result.arrayBuffer()));
                } else res.json(result);
            } catch { res.status(409).json({ error:"缺少作品或素材，无法读取完整画布。" }); }
            return;
        }
        const internal = /^\/(?:api(?:\/|$)|mcp(?:\/|$)|config$|canvas\/(?:activate|state|result)$|__canvas75\/connection$)/i.test(req.path);
        if (!internal) {
            if (!authentic(req)) return void res.sendStatus(403);
            return next();
        }
        if (!active()) {
            if(access.state.mode==="readonly" && authentic(req) && req.method==="GET" && /^\/api\/assets\/(images|media)\//.test(req.path)) return next();
            return void res.status(403).json({ error:"设备未激活或已停用。" });
        }
        if (req.method === "POST" && /^\/api\/models\/(?:task\/?$|execute|agent|task\/[^/]+\/resume)/i.test(req.path)) {
            await access.check(true);
            if (!active()) return void res.status(403).json({ error:"设备授权失效，未提交生成。" });
            if (access.state.mode !== "online" || !access.state.certificate) return void res.status(503).json({error:"生成需要连接管理主机，请检查办公网络。"});
        }
        next();
    });
    router.use(canvasActivation(profile, version, access));
    router.use(express.static(ui));
    router.get("/{*path}", (_req, res) => res.sendFile("index.html", { root: ui }));
    return { middleware: router, guard, allowEvents: active, close: async () => { unsubscribe(); } };
} }, import.meta.url);
