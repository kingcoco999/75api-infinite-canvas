import { randomBytes, createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import type { StudioAccess } from "./studio-access.js";
import type { WebHost } from "@infinite-canvas/server";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const officeHost = (value: string) => /^(?:127\.0\.0\.1$|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(value)
    && value.split(".").length === 4 && value.split(".").every(s => /^(?:0|[1-9]\d{0,2})$/.test(s) && Number(s) <= 255);

type Receipt = { address: string; id: string };
async function readOptional(file: string) {
    try { return await readFile(file, "utf8"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}

async function verify(address: string, body: object) {
    const response = await fetch("http://" + address + ":17479/v1/activation", {
        method: "POST", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);
    return { status: response.status, result };
}

const prompt = new URL("./activate.html", import.meta.url);
export function canvasActivation(directory: string, desktopVersion?: string, access?: StudioAccess): WebHost["middleware"] {
    const deviceFile = join(directory, "activation-device");
    // The short code is for matching the device in the admin UI. The server binds
    // the complete installation digest only after a successful redemption.
    let preparing: Promise<string> | undefined;
    async function prepareDevice() {
        const existing = await readOptional(deviceFile);
        if (existing) return existing;
        await mkdir(directory, { recursive: true });
        const value = randomBytes(32).toString("hex");
        try { await writeFile(deviceFile, value, { flag: "wx", mode: 0o600 }); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            const stored = await readOptional(deviceFile);
            if (!stored) throw error;
            return stored;
        }
        return value;
    }
    const deviceIdentity = () => preparing ??= prepareDevice().finally(() => { preparing = undefined; });
    const receiptFile = join(directory, "canvas-activation.json");
    const version = desktopVersion || readFile(new URL("../../../VERSION", import.meta.url), "utf8").then(v => v.trim()).catch(() => "");
    let busy = false;
    return async (req, res, next) => {
        const claim = req.path === "/__canvas75/redeem" && req.method === "POST";
        const connection = req.method === "GET" && req.path === "/__canvas75/connection";
        if (connection) {
            if (access && access.state.mode === "locked") return void res.sendStatus(403);
            if (req.headers["x-canvas75-client"] !== "1" || req.headers["sec-fetch-site"] !== "same-origin") {
                res.sendStatus(403);
                return;
            }
            try {
                const receipt = await readOptional(receiptFile), installation = await readOptional(deviceFile);
                if (!receipt || !installation) { res.sendStatus(403); return; }
                const { address, id }: Receipt = JSON.parse(receipt);
                if (!officeHost(address) || !/^[a-f0-9]{32}$/.test(id)) { res.sendStatus(403); return; }
                if (access && (id !== access.state.id || address !== access.state.address)) return void res.sendStatus(403);
                const device = hash(installation);
                const key = hash("canvas75-share:" + id + ":" + device).slice(0, 32);
                res.setHeader("Cache-Control", "no-store");
                if (access?.state.mode === "offline") return void res.json({ offline: true, owner: hash("canvas-team-member:" + key),label:access.state.label });
                res.json({ address, key, device: device.slice(0, 32) });
            } catch { res.sendStatus(503); }
            return;
        }
        const document = (req.method === "GET" || req.method === "HEAD") && (req.path === "/" || req.path === "/canvas" ||
            (desktopVersion && (req.path.endsWith(".html") || !req.path.split("/").pop()?.includes("."))) ||
            req.headers["sec-fetch-dest"] === "document" || req.headers.accept?.includes("text/html"));
        if (!claim && !document) return next();
        if (claim && (req.headers.origin !== "http://" + req.headers.host || !req.is("application/x-www-form-urlencoded"))) {
            res.sendStatus(403);
            return;
        }
        const show = async (message = "") => {
            const page = await readFile(prompt, "utf8");
            res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
            res.setHeader("Referrer-Policy", "same-origin");
            res.setHeader("Cache-Control", "no-store");
            const code = await deviceIdentity().then(value => hash(value).slice(0, 8).toUpperCase(), () => "");
            res.type("html").send(page.replace("<!--device-->", code || "暂不可用")
                .replace("<!--error-->", code ? (message === "请先激活这台电脑。" ? "" : message) : "无法保存设备信息，请检查本机目录权限。"));
        };
        try {
            if (!claim && access) {
                const state = await access.check(access.state.mode === "readonly" || access.state.mode === "locked");
                if (state.mode === "online" || (state.mode === "offline" && state.id)) return next();
                if (state.mode === "readonly") {
                    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; media-src 'self' data:; connect-src 'self'; style-src 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'");
                    res.setHeader("Cache-Control","no-store");
                    return void res.type("html").send(await readFile(new URL("./offline.html",import.meta.url),"utf8"));
                }
                return show(state.reason);
            }
            if (!claim) {
                const data = await readOptional(receiptFile);
                const installation = await readOptional(deviceFile);
                if (!data || !installation) return await show();
                const saved: Receipt = JSON.parse(data);
                if (!officeHost(saved.address) || !/^[a-f0-9]{32}$/.test(saved.id)) return await show("授权记录无效，请重新兑换。");
                const reply = await verify(saved.address, { action: "check", id: saved.id, device: hash(installation), version: await version });
                if (reply.status === 200 && reply.result?.valid === true) return next();
                return await show(reply.status === 403 ? "设备已解绑或授权已停用，请重新兑换。" : "授权服务暂时不可用，请检查管理后台。");
            }
            if (busy) return await show("正在处理其他兑换请求，请稍后刷新。");
            busy = true;
            try {
                const chunks = [];
                for await (const part of req) chunks.push(part);
                const form = new URLSearchParams(Buffer.concat(chunks).toString());
                const input = (form.get("code") ?? "").trim();
                const match = /^(?:([\d.]+)\/)?(C?75(?:-[a-f0-9]{4}){6})$/i.exec(input);
                const address = match?.[1] || "127.0.0.1";
                if (!match || !officeHost(address)) return await show("请粘贴管理后台复制的完整画布激活码。");
                const installation = await deviceIdentity();
                if (/^C75-/i.test(match[2])) {
                    if(!access)return await show("云端激活码请使用新版 Windows 桌面画布激活。");
                    const accepted=await access.cloud.claim(installation,address,match[2].toUpperCase()).catch(()=>null);
                    if(accepted===null)return await show("连接云端授权服务失败，请检查网络后重试。");
                    if(!accepted)return await show("云端激活码无效、已停用、已过期或已绑定其他设备。");
                    await access.revoke();
                    return void res.redirect(303,"/canvas");
                }
                const reply = await verify(address, { action: "claim", proof: hash("canvas75-redeem:" + match[2].toUpperCase()), device: hash(installation) });
                if (reply.status === 401) return await show("激活码无效，请核对后重试。");
                if (reply.status === 403) return await show("激活码已停用，请联系管理员。");
                if (reply.status === 409) return await show("此码已绑定其他电脑，请联系管理员解绑。");
                const id = reply.result?.id;
                if (reply.status !== 200 || typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) return await show("兑换失败，请确认管理后台已更新并启动。");
                await writeFile(receiptFile + ".part", JSON.stringify({ address, id }), { mode: 0o600 });
                await rename(receiptFile + ".part", receiptFile);
                if (access) await access.revoke();
                res.redirect(303, "/canvas");
            } finally { busy = false; }
        } catch {
            if (!res.headersSent) await show("暂时无法验证。请检查管理后台、办公网络和本机授权目录，然后刷新。").catch(() => res.sendStatus(503));
        }
    };
}
