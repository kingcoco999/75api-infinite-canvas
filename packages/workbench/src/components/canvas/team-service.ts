import { z } from "zod";
import { network } from "@workbench/services/network/runtime";
import { snapshotSchema, summarySchema, type TeamSnapshot } from "./team-snapshot";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const catalog = z.object({
    admin: z.boolean(), owner: hash, name: z.string(), address: z.string().optional(),
    members: z.array(z.object({ id: hash, name: z.string(), active: z.boolean(), key: z.string().regex(/^[a-f0-9]{32}$/) })).default([]),
    items: z.array(z.object({ id: z.string().regex(/^[a-f0-9]{64}\.[a-f0-9]{64}$/), updated: z.number(), info: z.string() })),
});

function officeIP(ip: string) {
    const parts = ip.split(".");
    return ip === "127.0.0.1" || (parts.length === 4 && parts.every(s => /^(0|[1-9]\d{0,2})$/.test(s) && Number(s) <= 255)
        && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip));
}

const encoder = new TextEncoder();
async function digest(input: string) {
    const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(input));
    return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
}

async function cipherKey(secret: string) {
    return crypto.subtle.importKey("raw", Uint8Array.from(secret.match(/../g)!, hex => parseInt(hex, 16)), "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(secret: string, label: string, data: unknown) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(label) },
        await cipherKey(secret), encoder.encode(JSON.stringify(data)));
    return new Blob([iv, bytes]);
}

async function unseal(secret: string, label: string, data: ArrayBuffer) {
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12), additionalData: encoder.encode(label) },
        await cipherKey(secret), data.slice(12));
    return JSON.parse(new TextDecoder().decode(bytes));
}

export async function connectTeam(code: string, signal: AbortSignal) {
    const [ip, secret, extra] = code.trim().split("/");
    if (!officeIP(ip) || !/^[a-f0-9]{32}$/.test(secret) || extra !== undefined) throw new Error("请粘贴完整的管理员连接码或成员邀请码。");
    if (network.kind !== "server" || !crypto.subtle) throw new Error("请在本机开发版打开团队画布。");
    const authorization = "Bearer " + await digest("canvas-team-v1:" + secret);
    async function request(path: string, signal: AbortSignal, method = "GET", body?: Blob) {
        const url = network.url("http://" + ip + ":17479/v1/team" + path, "sync");
        const response = await fetch(url, { method, signal, body, headers: { authorization }, cache: "no-store", redirect: "error", credentials: "omit" })
            .catch(() => { throw new Error("连接失败，请检查团队主机地址和办公网络。"); });
        if (response.status === 401) throw new Error("连接码无效，请向管理员确认。");
        if (response.status === 403) throw new Error("成员已停用或无权操作，请联系管理员。");
        if (response.status === 404) throw new Error("快照已撤回，请刷新列表。");
        if (response.status === 409) throw new Error("成员重名或正在保存，请刷新后重试。");
        if (!response.ok) throw new Error("团队服务未响应，请确认主机已启动团队查看，且办公网络允许访问端口 17479。");
        return response;
    }

    const result = catalog.safeParse(await (await request("", signal)).json());
    if (!result.success) throw new Error("团队服务数据格式不正确，请确认版本一致。");
    const { owner, admin, members, name, address } = result.data;
    if (owner !== await digest("canvas-team-member:" + secret) || (admin && (ip !== "127.0.0.1" || !address || !officeIP(address)))) throw new Error("团队主机身份异常。");
    const keyFor = (id: string) => {
        const key = id.startsWith(owner + ".") ? secret : members.find(m => id.startsWith(m.id + "."))?.key;
        if (!key) throw new Error("无法识别发布者。");
        return key;
    };
    const items = await Promise.all(result.data.items.map(async ({ id, info, updated }) => {
        try {
            const data = Uint8Array.from(atob(info), c => c.charCodeAt(0));
            const summary = summarySchema.parse(await unseal(keyFor(id), id + "/summary", data.buffer));
            return { id, updated, summary };
        } catch { return { id, updated, summary: null }; }
    }));
    const projectKey = async (projectId: string) => owner + "." + await digest(projectId);
    return {
        owner, admin, name, items: items.sort((a, b) => b.updated - a.updated),
        members: members.map(({ id, name, active, key }) => ({ id, name, active, invite: address + "/" + key })),
        projectKey,
        async saveMember(change: { name: string } | { id: string; active: boolean }, signal: AbortSignal) {
            await request("/members", signal, "POST", new Blob([JSON.stringify(change)], { type: "application/json" }));
        },
        async publish(projectId: string, snapshot: TeamSnapshot, signal: AbortSignal) {
            const id = await projectKey(projectId);
            const summary = await seal(secret, id + "/summary", snapshot.summary);
            const length = new DataView(new ArrayBuffer(4));
            length.setUint32(0, summary.size);
            const graph = await seal(secret, id + "/graph", snapshot);
            await request("/" + id, signal, "PUT", new Blob([length, summary, graph], { type: "application/octet-stream" }));
        },
        async view(id: string, signal: AbortSignal) {
            const bytes = await (await request("/" + id, signal)).arrayBuffer();
            try {
                const offset = new DataView(bytes).getUint32(0) + 4;
                return snapshotSchema.parse(await unseal(keyFor(id), id + "/graph", bytes.slice(offset)));
            } catch { throw new Error("快照校验失败，请让成员重新发布。"); }
        },
        async remove(id: string, signal: AbortSignal) { await request("/" + id, signal, "DELETE"); },
    };
}
export type Team = Awaited<ReturnType<typeof connectTeam>>;
